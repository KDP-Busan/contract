// 다회용기 반납기 제어 보드 (ESP32-S3-DevKitC-1 N16R8)
//
// 하는 일
//   - 0.3초마다 서버에 센서 상태를 보고하고, "몇 번 칸을 열어라"는 명령을 받는다 (POST /device/poll)
//   - 명령을 받으면: 덮개·수거통·바닥판 확인 → 바닥판 열기 → 낙하 센서 대기 → 닫기 → 결과 보고
//   - 닫히지 않으면(걸림) 스스로 멈추고, 복구 버튼을 누르면 다시 닫아 본다
//
// 서버와의 약속은 저장소의 scripts/lib/bays.ts (DeviceReport / DeviceReply) 와 같다.
// 보드 없이 같은 동작을 흉내 내는 scripts/device-sim.ts 가 기준 구현이다.
//
// 필요한 것: 보드 패키지 esp32 (Espressif) 3.x, 라이브러리 ESP32Servo, ArduinoJson 7.x
// 보드 설정: ESP32S3 Dev Module, USB CDC On Boot = Enabled, PSRAM = OPI PSRAM, Flash 16MB
//
// 시리얼 모니터(115200)에 1초마다 입력 상태가 나온다. 배선 확인은 이것으로 한다.

#include <ArduinoJson.h>
#include <ESP32Servo.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>

#include "config.h"

static const int BAYS = 2;

// ---------------------------------------------------------------- 낙하 센서
// 용기는 수 밀리초 만에 지나간다. 루프에서 읽으면 놓치므로 인터럽트로 잡아 둔다.
static int beamBlockedLevel[BAYS] = {LOW, LOW}; // 부팅 때 빈 상태를 읽어 반대값으로 정한다
static volatile bool beamHit[BAYS] = {false, false};

static void IRAM_ATTR onBeam0() {
  if (digitalRead(PIN_BEAM[0]) == beamBlockedLevel[0]) beamHit[0] = true;
}
static void IRAM_ATTR onBeam1() {
  if (digitalRead(PIN_BEAM[1]) == beamBlockedLevel[1]) beamHit[1] = true;
}

// ---------------------------------------------------------------- 상태
enum Phase { IDLE, OPENING, WAIT_DROP, CLOSING };
struct Cycle {
  Phase phase = IDLE;
  int bay = 0;
  uint32_t id = 0;
  uint32_t since = 0;
  bool dropped = false;
};
struct Done {
  uint32_t id;
  int bay;
  const char *result;
};

static Servo servos[BAYS];
static Cycle cycle;
static Done doneList[4];
static int doneCount = 0;
static uint32_t lastStartedId = 0;
static const char *fault = nullptr; // "jam" 이면 걸림

// 네트워크 작업과 제어 루프가 같이 보는 값은 이 잠금 안에서만 읽고 쓴다
static SemaphoreHandle_t lock;
static volatile uint32_t requestedId = 0;
static volatile int requestedBay = -1;

static bool pressed(int pin) { return digitalRead(pin) == SWITCH_PRESSED; }
static bool floorClosed(int bay) { return pressed(PIN_FLOOR_CLOSED[bay]); }
static bool binPresent(int bay) { return pressed(PIN_BIN[bay]); }
static bool lidClosed() { return pressed(PIN_LID); }

static void pushDone(uint32_t id, int bay, const char *result) {
  xSemaphoreTake(lock, portMAX_DELAY);
  if (doneCount < 4) doneList[doneCount++] = {id, bay, result};
  xSemaphoreGive(lock);
  Serial.printf("칸 %d 열기 #%u → %s\n", bay, id, result);
}

// ---------------------------------------------------------------- 열기 한 번
static void startCycle(uint32_t id, int bay) {
  lastStartedId = id;
  if (fault || !lidClosed() || !binPresent(bay) || !floorClosed(bay)) {
    pushDone(id, bay, "blocked"); // 덮개 열림, 수거통 없음, 바닥판이 이미 열림
    return;
  }
  beamHit[bay] = false;
  cycle = Cycle();
  cycle.phase = OPENING;
  cycle.bay = bay;
  cycle.id = id;
  cycle.since = millis();
  servos[bay].write(SERVO_OPEN_DEG[bay]);
}

static void runCycle() {
  if (cycle.phase == IDLE) return;
  const int bay = cycle.bay;
  const uint32_t elapsed = millis() - cycle.since;
  if (beamHit[bay]) cycle.dropped = true;

  // 덮개가 열리면 바로 닫는다 (손이 들어올 수 있다)
  if (!lidClosed() && cycle.phase != CLOSING) {
    servos[bay].write(SERVO_CLOSED_DEG[bay]);
    cycle.phase = CLOSING;
    cycle.since = millis();
    return;
  }

  switch (cycle.phase) {
    case OPENING: {
      const bool reached = USE_FLOOR_OPEN_SWITCH ? pressed(PIN_FLOOR_OPEN[bay]) : false;
      if (reached || elapsed >= OPEN_MOVE_MS) {
        cycle.phase = WAIT_DROP;
        cycle.since = millis();
      }
      break;
    }
    case WAIT_DROP:
      // 떨어진 것을 봤으면 조금 더 열어 뒀다가 닫는다
      if ((cycle.dropped && elapsed >= 300) || elapsed >= DROP_WAIT_MS) {
        servos[bay].write(SERVO_CLOSED_DEG[bay]);
        cycle.phase = CLOSING;
        cycle.since = millis();
      }
      break;
    case CLOSING:
      if (floorClosed(bay)) {
        pushDone(cycle.id, bay, cycle.dropped ? "dropped" : "timeout");
        cycle.phase = IDLE;
      } else if (elapsed >= CLOSE_MOVE_MS) {
        fault = "jam"; // 닫히지 않음. 복구 버튼을 누를 때까지 멈춘다.
        pushDone(cycle.id, bay, cycle.dropped ? "dropped" : "jam");
        cycle.phase = IDLE;
      }
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------- 복구 버튼
static void handleRecover() {
  static uint32_t pressedAt = 0;
  static bool handled = false; // 한 번 누르면 한 번만 동작
  const bool down = digitalRead(PIN_RECOVER) == LOW;
  if (!down) {
    pressedAt = 0;
    handled = false;
    return;
  }
  if (pressedAt == 0) pressedAt = millis();
  if (handled || millis() - pressedAt < 800 || cycle.phase != IDLE) return; // 0.8초 눌러야 동작
  handled = true;
  Serial.println("복구: 바닥판을 닫고 상태를 다시 확인");
  for (int bay = 0; bay < BAYS; bay++) servos[bay].write(SERVO_CLOSED_DEG[bay]);
  delay(CLOSE_MOVE_MS);
  if (floorClosed(0) && floorClosed(1)) fault = nullptr;
}

// ---------------------------------------------------------------- 서버 통신 (별도 작업)
static void pollOnce() {
  JsonDocument report;
  xSemaphoreTake(lock, portMAX_DELAY);
  report["lidClosed"] = lidClosed();
  if (fault) report["fault"] = fault;
  else report["fault"] = nullptr;
  JsonArray bays = report["bays"].to<JsonArray>();
  for (int bay = 0; bay < BAYS; bay++) {
    JsonObject b = bays.add<JsonObject>();
    b["floorClosed"] = floorClosed(bay);
    b["bin"] = binPresent(bay);
  }
  JsonArray done = report["done"].to<JsonArray>();
  for (int i = 0; i < doneCount; i++) {
    JsonObject d = done.add<JsonObject>();
    d["id"] = doneList[i].id;
    d["bay"] = doneList[i].bay;
    d["result"] = doneList[i].result;
  }
  xSemaphoreGive(lock);

  String body;
  serializeJson(report, body);

  const String url = String(SERVER_URL) + "/device/poll";
  WiFiClient plain;
  WiFiClientSecure secure;
  secure.setInsecure(); // 시연용: 인증서를 검증하지 않는다
  HTTPClient http;
  http.setTimeout(3000);
  const bool began = url.startsWith("https") ? http.begin(secure, url) : http.begin(plain, url);
  if (!began) return;
  http.addHeader("content-type", "application/json");
  http.addHeader("x-device-token", DEVICE_TOKEN);
  const int status = http.POST(body);
  if (status != 200) {
    Serial.printf("서버 응답 %d\n", status);
    http.end();
    return;
  }
  JsonDocument reply;
  const DeserializationError error = deserializeJson(reply, http.getString());
  http.end();
  if (error) return;

  xSemaphoreTake(lock, portMAX_DELAY);
  // 서버가 받았다고 한 결과는 그만 보낸다
  for (JsonVariant ack : reply["ack"].as<JsonArray>()) {
    const uint32_t id = ack.as<uint32_t>();
    int kept = 0;
    for (int i = 0; i < doneCount; i++)
      if (doneList[i].id != id) doneList[kept++] = doneList[i];
    doneCount = kept;
  }
  // 새 명령만 받는다. 같은 id를 두 번 실행하지 않는다.
  if (!reply["open"].isNull()) {
    const uint32_t id = reply["open"]["id"].as<uint32_t>();
    const int bay = reply["open"]["bay"].as<int>();
    if (id != lastStartedId && id != requestedId && bay >= 0 && bay < BAYS) {
      requestedId = id;
      requestedBay = bay;
    }
  }
  xSemaphoreGive(lock);
}

static void networkTask(void *) {
  for (;;) {
    if (WiFi.status() != WL_CONNECTED) {
      Serial.println("와이파이 연결 중…");
      WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
      for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) vTaskDelay(pdMS_TO_TICKS(250));
      if (WiFi.status() == WL_CONNECTED) Serial.printf("연결됨 %s\n", WiFi.localIP().toString().c_str());
      continue;
    }
    pollOnce();
    vTaskDelay(pdMS_TO_TICKS(POLL_INTERVAL_MS));
  }
}

// ---------------------------------------------------------------- 시작
void setup() {
  Serial.begin(115200);
  lock = xSemaphoreCreateMutex();

  for (int bay = 0; bay < BAYS; bay++) {
    pinMode(PIN_BEAM[bay], INPUT_PULLUP); // NPN 출력이라 풀업이 필요하다
    pinMode(PIN_FLOOR_CLOSED[bay], INPUT_PULLUP);
    pinMode(PIN_FLOOR_OPEN[bay], INPUT_PULLUP);
    pinMode(PIN_BIN[bay], INPUT_PULLUP);
    servos[bay].setPeriodHertz(50);
    servos[bay].attach(PIN_SERVO[bay], 500, 2500);
    servos[bay].write(SERVO_CLOSED_DEG[bay]);
  }
  pinMode(PIN_LID, INPUT_PULLUP);
  pinMode(PIN_RECOVER, INPUT_PULLUP);

  // 낙하 센서: 켤 때는 빔이 막혀 있지 않다고 보고, 지금 값의 반대를 "막힘"으로 정한다.
  // 센서 종류에 따라 막혔을 때 HIGH 인지 LOW 인지가 달라서 이렇게 맞춘다.
  delay(300);
  for (int bay = 0; bay < BAYS; bay++) beamBlockedLevel[bay] = digitalRead(PIN_BEAM[bay]) == HIGH ? LOW : HIGH;
  attachInterrupt(digitalPinToInterrupt(PIN_BEAM[0]), onBeam0, CHANGE);
  attachInterrupt(digitalPinToInterrupt(PIN_BEAM[1]), onBeam1, CHANGE);

  WiFi.mode(WIFI_STA);
  xTaskCreatePinnedToCore(networkTask, "network", 12288, nullptr, 1, nullptr, 0);
  Serial.println("제어 보드 시작");
}

void loop() {
  // 서버가 요청한 열기를 시작한다
  if (cycle.phase == IDLE && requestedBay >= 0) {
    xSemaphoreTake(lock, portMAX_DELAY);
    const uint32_t id = requestedId;
    const int bay = requestedBay;
    requestedBay = -1;
    xSemaphoreGive(lock);
    startCycle(id, bay);
  }
  runCycle();
  handleRecover();

  // 진단 출력: 배선과 스위치 방향을 여기서 확인한다
  static uint32_t printedAt = 0;
  if (millis() - printedAt >= 1000) {
    printedAt = millis();
    Serial.printf("D 입력 | 덮개 %d | 칸0 닫힘 %d 열림 %d 수거통 %d 빔 %d | 칸1 닫힘 %d 열림 %d 수거통 %d 빔 %d | 고장 %s\n",
                  lidClosed(), floorClosed(0), pressed(PIN_FLOOR_OPEN[0]), binPresent(0), digitalRead(PIN_BEAM[0]),
                  floorClosed(1), pressed(PIN_FLOOR_OPEN[1]), binPresent(1), digitalRead(PIN_BEAM[1]),
                  fault ? fault : "없음");
  }
  delay(2);
}

// 다회용기 반납기 카메라 보드 (ESP32-S3 + OV2640, N16R8)
//
// 하는 일: 두 칸이 같이 보이는 사진을 0.4초마다 찍어 서버로 보낸다 (POST /device/frame, JPEG).
// 칸에 용기가 있는지는 서버가 판단한다. 이 보드는 사진만 보낸다.
// 사진의 왼쪽 절반이 0번 칸(컵), 오른쪽 절반이 1번 칸(그릇)이 되도록 단다.
// 방향이 반대면 서버의 BAY_ROIS 환경 변수로 영역을 바꾼다.
//
// 필요한 것: 보드 패키지 esp32 (Espressif) 3.x (esp_camera 포함)
// 보드 설정: ESP32S3 Dev Module, PSRAM = OPI PSRAM, Flash 16MB, USB CDC On Boot = Enabled

#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <time.h>

#include "esp_camera.h"

#include "config.h"

#ifndef SERVER_ROOT_CA
#define SERVER_ROOT_CA ""
#endif
#ifndef ALLOW_PLAINTEXT_LOCAL
#define ALLOW_PLAINTEXT_LOCAL false
#endif

static bool startCamera() {
  camera_config_t config = {};
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer = LEDC_TIMER_0;
  config.pin_d0 = CAM_PIN_D0;
  config.pin_d1 = CAM_PIN_D1;
  config.pin_d2 = CAM_PIN_D2;
  config.pin_d3 = CAM_PIN_D3;
  config.pin_d4 = CAM_PIN_D4;
  config.pin_d5 = CAM_PIN_D5;
  config.pin_d6 = CAM_PIN_D6;
  config.pin_d7 = CAM_PIN_D7;
  config.pin_xclk = CAM_PIN_XCLK;
  config.pin_pclk = CAM_PIN_PCLK;
  config.pin_vsync = CAM_PIN_VSYNC;
  config.pin_href = CAM_PIN_HREF;
  config.pin_sccb_sda = CAM_PIN_SIOD;
  config.pin_sccb_scl = CAM_PIN_SIOC;
  config.pin_pwdn = CAM_PIN_PWDN;
  config.pin_reset = CAM_PIN_RESET;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_JPEG;
  config.frame_size = FRAMESIZE_QVGA; // 320x240. 칸에 뭔가 있는지만 보면 되므로 작게 찍는다.
  config.jpeg_quality = 12;
  config.fb_count = 2;
  config.fb_location = CAMERA_FB_IN_PSRAM;
  config.grab_mode = CAMERA_GRAB_LATEST; // 오래된 사진 말고 방금 찍은 것을 보낸다

  if (esp_camera_init(&config) != ESP_OK) return false;

  // 밝기가 스스로 출렁이면 "기준과 다름"으로 오인할 수 있어 자동 조절을 끈다 (조명은 항상 켜 둔다)
  sensor_t *sensor = esp_camera_sensor_get();
  if (sensor) {
    sensor->set_whitebal(sensor, 0);
    sensor->set_awb_gain(sensor, 0);
    sensor->set_exposure_ctrl(sensor, 0);
    sensor->set_gain_ctrl(sensor, 0);
    sensor->set_aec_value(sensor, 300);
    sensor->set_agc_gain(sensor, 4);
  }
  return true;
}

static void sendFrame() {
  const String url = String(SERVER_URL) + "/device/frame";
  const bool https = url.startsWith("https://");
  if (https ? !SERVER_ROOT_CA[0] || time(nullptr) < 1700000000 :
      !ALLOW_PLAINTEXT_LOCAL || !url.startsWith("http://")) return;
  camera_fb_t *frame = esp_camera_fb_get();
  if (!frame) {
    Serial.println("사진을 찍지 못함");
    return;
  }

  WiFiClient plain;
  WiFiClientSecure secure;
  if (https) secure.setCACert(SERVER_ROOT_CA);
  HTTPClient http;
  http.setTimeout(4000);
  const bool began = https ? http.begin(secure, url) : http.begin(plain, url);
  if (began) {
    http.addHeader("content-type", "image/jpeg");
    http.addHeader("x-device-token", DEVICE_TOKEN);
    const int status = http.POST(frame->buf, frame->len);
    // 응답 예: {"present":[true,false],"diff":[31.2,0.4]}  ← 영역과 문턱값을 맞출 때 본다
    static uint32_t printedAt = 0;
    if (status != 200) Serial.printf("서버 응답 %d\n", status);
    else if (millis() - printedAt >= 2000) {
      printedAt = millis();
      Serial.printf("%u바이트 → %s\n", (unsigned)frame->len, http.getString().c_str());
    }
    http.end();
  }
  esp_camera_fb_return(frame);
}

void setup() {
  Serial.begin(115200);
  if (!startCamera()) {
    Serial.println("카메라 시작 실패: config.h 의 핀 배치와 PSRAM 설정을 확인");
    delay(5000);
    ESP.restart();
  }
  WiFi.mode(WIFI_STA);
  Serial.println("카메라 보드 시작");
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("와이파이 연결 중…");
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) delay(250);
    if (WiFi.status() == WL_CONNECTED) {
      configTime(0, 0, "pool.ntp.org", "time.google.com");
      Serial.printf("연결됨 %s\n", WiFi.localIP().toString().c_str());
    }
    return;
  }
  const uint32_t startedAt = millis();
  sendFrame();
  const uint32_t took = millis() - startedAt;
  if (took < FRAME_INTERVAL_MS) delay(FRAME_INTERVAL_MS - took);
}

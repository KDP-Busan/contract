// 제어 보드 설정. 이 파일을 config.h 로 복사한 뒤 값을 채운다. config.h 는 git에 올리지 않는다.
#pragma once

// ---------------------------------------------------------------- 네트워크
#define WIFI_SSID "와이파이 이름"
#define WIFI_PASSWORD "와이파이 비밀번호"
// 서버 주소. 끝에 / 없이. 같은 공유기면 http://PC의IP:8787, 터널이면 https://xxxx.lhr.life
#define SERVER_URL "http://192.168.0.10:8787"
// 서버를 켤 때 로그에 나오는 "기기 토큰". 서버를 DEVICE_TOKEN=값 으로 켜면 고정된다.
#define DEVICE_TOKEN ""

// ---------------------------------------------------------------- 핀 (ESP32-S3-DevKitC-1 N16R8)
// 쓰지 않는 핀: 0·3·45·46(부팅 설정), 19·20(USB), 35·36·37(내장 PSRAM), 43·44(시리얼), 48(RGB LED)
// 칸 번호: 0 = 컵 칸, 1 = 그릇 칸
static const int PIN_SERVO[2] = {4, 5};         // MG996R 신호선 (주황/노랑)
static const int PIN_BEAM[2] = {6, 7};          // SEN0503 수신부 OUT (흰 선)
static const int PIN_FLOOR_CLOSED[2] = {15, 17}; // 바닥판 닫힘 위치 스위치
static const int PIN_FLOOR_OPEN[2] = {16, 18};   // 바닥판 열림 위치 스위치
static const int PIN_BIN[2] = {8, 9};           // 수거통 스위치
static const int PIN_LID = 10;                  // 덮개 스위치
static const int PIN_RECOVER = 11;              // 복구 버튼 (택트 스위치, 다른 쪽은 GND)

// ---------------------------------------------------------------- 신호 방향
// 리미트 스위치가 눌렸을 때의 핀 값. 엔드스톱 모듈은 보통 눌리면 LOW 다.
// 시리얼 모니터의 진단 출력(D 입력)으로 실제 값을 보고 맞춘다.
#define SWITCH_PRESSED LOW
// 덮개·수거통 스위치는 "닫혔을 때 / 제자리에 있을 때" 눌리도록 단다.
// 바닥판 열림 스위치를 달지 않았으면 0 으로 둔다 (시간으로만 판단).
#define USE_FLOOR_OPEN_SWITCH 1

// ---------------------------------------------------------------- 동작
static const int SERVO_CLOSED_DEG[2] = {0, 0};   // 바닥판이 닫힌 각도
static const int SERVO_OPEN_DEG[2] = {90, 90};   // 바닥판이 열린 각도. 반대로 달았으면 두 값을 바꾼다.
#define OPEN_MOVE_MS 700     // 여는 데 걸리는 시간
#define DROP_WAIT_MS 2500    // 열린 뒤 낙하 센서를 기다리는 시간
#define CLOSE_MOVE_MS 1500   // 닫힘 스위치가 눌릴 때까지 기다리는 시간. 넘으면 걸림으로 본다.
#define POLL_INTERVAL_MS 300 // 서버에 보고하는 간격

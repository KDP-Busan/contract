// 카메라 보드 설정. 이 파일을 config.h 로 복사한 뒤 값을 채운다. config.h 는 git에 올리지 않는다.
#pragma once

#define WIFI_SSID "와이파이 이름"
#define WIFI_PASSWORD "와이파이 비밀번호"
// 제어 보드와 같은 서버 주소, 같은 기기 토큰
#define SERVER_URL "https://반납기서버주소"
#define SERVER_ROOT_CA ""
#define ALLOW_PLAINTEXT_LOCAL false
#define DEVICE_TOKEN ""

// 사진을 보내는 간격. 서버는 연속 2장에 용기가 보여야 바닥판을 연다.
#define FRAME_INTERVAL_MS 400

// ---------------------------------------------------------------- 카메라 핀
// "ESP32-S3-CAM / ESP32-S3 WROOM CAM" (Freenove 호환, ESP32-S3-EYE 배치) 기준이다.
// 판매 페이지에서 핀 배치를 확인하지 못했다. 보드 뒷면 표기나 판매자 자료와 다르면 여기를 고친다.
// 카메라가 초기화되지 않으면(시리얼에 "카메라 시작 실패") 이 값이 맞지 않는 것이다.
#define CAM_PIN_PWDN -1
#define CAM_PIN_RESET -1
#define CAM_PIN_XCLK 15
#define CAM_PIN_SIOD 4
#define CAM_PIN_SIOC 5
#define CAM_PIN_D7 16
#define CAM_PIN_D6 17
#define CAM_PIN_D5 18
#define CAM_PIN_D4 12
#define CAM_PIN_D3 10
#define CAM_PIN_D2 8
#define CAM_PIN_D1 9
#define CAM_PIN_D0 11
#define CAM_PIN_VSYNC 6
#define CAM_PIN_HREF 7
#define CAM_PIN_PCLK 13

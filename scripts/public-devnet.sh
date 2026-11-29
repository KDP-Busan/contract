#!/usr/bin/env bash
# Devnet 캠페인 + 휴대폰에서 열리는 임시 공개 주소. WSL에서 실행한다. 먼저 npm run devnet:setup.
#   1) 화면·연결 페이지를 빌드한다
#   2) ssh로 localhost.run 터널을 열어 https 주소를 받는다 (실행 중에만 열린다)
#   3) 그 주소를 QR에 넣어 서버(:8787)를 띄운다. 서버가 화면과 연결 페이지도 내준다.
# 밖에 공개되는 것은 연결 페이지와 GET /config, POST /link 뿐이고, 나머지는 토큰이 있어야 한다.
cd "$(dirname "$0")/.."
. scripts/env.sh
set -e
: "${KIOSK_TOKEN:?운영자 토큰 필요}"
: "${DEVICE_TOKEN:?기기 토큰 필요}"
PORT="${KIOSK_PORT:-8787}"
npx vite build display >/dev/null
LOG="$(mktemp)"
PIDS=()
trap 'kill "${PIDS[@]}" 2>/dev/null || true; wait 2>/dev/null || true; rm -f "$LOG"' EXIT
# 터널이 끊기면 다시 연다. 무료 터널은 주소가 주기적으로 바뀌고, 서버가 이 로그에서 최신 주소를 읽어 QR을 갱신한다.
(
  trap 'kill $(jobs -p) 2>/dev/null' EXIT
  while true; do
    ssh -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes \
      -R "80:localhost:$PORT" nokey@localhost.run >> "$LOG" 2>&1 || true
    sleep 2
  done
) &
PIDS+=($!)
PUBLIC_URL=""
for _ in $(seq 1 40); do
  PUBLIC_URL="$(grep -oE 'https://[a-z0-9.-]+\.lhr\.life' "$LOG" | tail -1 || true)"
  [ -n "$PUBLIC_URL" ] && break
  sleep 0.5
done
if [ -z "$PUBLIC_URL" ]; then echo "터널 주소를 받지 못했습니다:"; cat "$LOG"; exit 1; fi
echo "공개 주소 $PUBLIC_URL"
KIOSK_CHAIN=devnet PUBLIC_URL="$PUBLIC_URL" TUNNEL_LOG="$LOG" KIOSK_PORT="$PORT" npx tsx scripts/kiosk-sim.ts

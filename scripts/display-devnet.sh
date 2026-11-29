#!/usr/bin/env bash
# 기기 화면을 Devnet 캠페인에 붙여 돌린다. WSL에서 실행한다. 먼저 npm run devnet:setup.
#   시뮬레이터(기기·승인 서버 역할, :8787) + 화면 개발 서버(:5173)
#   휴대폰으로 QR을 찍으려면 휴대폰에서 접속되는 주소를 LINK_PAGE_URL, KIOSK_PUBLIC_URL 로 넘긴다.
cd "$(dirname "$0")/.."
. scripts/env.sh
set -e
: "${KIOSK_TOKEN:?운영자 토큰 필요}"
: "${DEVICE_TOKEN:?기기 토큰 필요}"
PIDS=()
trap 'kill "${PIDS[@]}" 2>/dev/null || true; wait 2>/dev/null || true' EXIT
KIOSK_CHAIN=devnet npx tsx scripts/kiosk-sim.ts &
PIDS+=($!)
npx vite display --host 127.0.0.1

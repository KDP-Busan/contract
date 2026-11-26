#!/usr/bin/env bash
# 기기 화면을 로컬에서 끝까지 돌려 본다. WSL에서 실행한다.
#   로컬 검증기 + 시뮬레이터(기기·승인 서버 역할, :8787) + 화면 개발 서버(:5173)
#   브라우저에서 http://localhost:5173/?panel 을 연다.
cd "$(dirname "$0")/.."
. scripts/env.sh
set -e

SO=target/deploy/return_vault.so
[ -f "$SO" ] || anchor build
PROGRAM_ID="$(solana address -k target/deploy/return_vault-keypair.json)"
[ -f "$HOME/.config/solana/id.json" ] || solana-keygen new --no-bip39-passphrase -s -o "$HOME/.config/solana/id.json" >/dev/null

LEDGER="$(mktemp -d)"
PIDS=()
trap 'kill "${PIDS[@]}" 2>/dev/null || true; wait 2>/dev/null || true; rm -rf "$LEDGER"' EXIT

solana-test-validator --reset --quiet --ledger "$LEDGER" --bpf-program "$PROGRAM_ID" "$SO" >/dev/null 2>&1 &
PIDS+=($!)
for _ in $(seq 1 60); do
  solana cluster-version -u http://127.0.0.1:8899 >/dev/null 2>&1 && break
  sleep 1
done

npx tsx scripts/kiosk-sim.ts &
PIDS+=($!)

npx vite display --host 0.0.0.0

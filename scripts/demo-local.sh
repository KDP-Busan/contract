#!/usr/bin/env bash
# 로컬 검증기를 띄우고 시연 스크립트를 한 번 돌린 뒤 끈다. WSL에서 실행한다.
#   npm run demo:local
#   npm run demo:local -- 컵 그릇 그릇
cd "$(dirname "$0")/.."
. scripts/env.sh
set -e

SO=target/deploy/return_vault.so
[ -f "$SO" ] || anchor build
PROGRAM_ID="$(solana address -k target/deploy/return_vault-keypair.json)"
[ -f "$HOME/.config/solana/id.json" ] || solana-keygen new --no-bip39-passphrase -s -o "$HOME/.config/solana/id.json" >/dev/null

LEDGER="$(mktemp -d)"
solana-test-validator --reset --quiet --ledger "$LEDGER" --bpf-program "$PROGRAM_ID" "$SO" >/dev/null 2>&1 &
VALIDATOR=$!
trap 'kill "$VALIDATOR" 2>/dev/null || true; wait "$VALIDATOR" 2>/dev/null || true; rm -rf "$LEDGER"' EXIT

for _ in $(seq 1 60); do
  solana cluster-version -u http://127.0.0.1:8899 >/dev/null 2>&1 && break
  sleep 1
done

npx tsx scripts/demo.ts "$@"

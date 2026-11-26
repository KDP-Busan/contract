#!/usr/bin/env bash
# 프로그램을 Devnet에 배포(또는 업그레이드)한다. WSL에서 실행한다.
# 배포 지갑은 Solana CLI 기본 지갑이고, Devnet SOL이 3 SOL쯤 필요하다(대부분 프로그램 계정에 묶인다).
cd "$(dirname "$0")/.."
. scripts/env.sh
set -e
SO=target/deploy/return_vault.so
[ -f "$SO" ] || anchor build
echo "배포 지갑 $(solana address)  잔액 $(solana balance -u devnet)"
solana program deploy "$SO" --program-id target/deploy/return_vault-keypair.json -u devnet
solana program show "$(solana address -k target/deploy/return_vault-keypair.json)" -u devnet

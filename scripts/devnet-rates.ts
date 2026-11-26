/**
 * Devnet 캠페인의 품목별 단가를 바꾼다. 캠페인·볼트는 그대로 두고 단가만 바뀐다.
 *
 *   npm run devnet:rates              # 지금 단가 보기
 *   npm run devnet:rates -- 120 180   # 컵 120, 그릇 180 으로 변경 (0이면 그 품목은 보상 중단)
 *
 * 단가는 접수 중지 상태에서만 바꿀 수 있어서, 접수 중지 → 변경 → 접수 재개를 차례로 실행한다.
 * 변경 전에 이미 투입돼 정산을 기다리는 건이 있으면 먼저 정산을 끝내고 실행한다
 * (안내한 금액과 달라지면 그 건의 정산은 TotalMismatch로 거절된다).
 */
import { BN } from "@anchor-lang/core";

import * as rv from "../sdk/return-vault";
import { loadDevnetCampaign } from "./lib/devnet";

async function main() {
  const { admin, reader, authority, campaign, setIntake } = await loadDevnetCampaign();
  const show = async (label: string) => {
    const view = await rv.fetchCampaignView(reader, campaign);
    const rates = view.rates.map((r, i) => (r > 0n ? `${rv.ITEM_LABELS[i] ?? `품목 ${i}`} ${r}` : null)).filter(Boolean);
    console.log(`${label}: ${rates.join(", ")}  (상태 ${view.status})`);
    return view;
  };

  const args = process.argv.slice(2);
  const before = await show("현재 단가");
  if (args.length === 0) return;

  const values = args.map((a) => {
    if (!/^\d+$/.test(a)) throw new Error(`단가는 0 이상의 정수: ${a}`);
    return BigInt(a);
  });
  if (values.length > rv.MAX_ITEM_TYPES) throw new Error(`품목은 ${rv.MAX_ITEM_TYPES}개까지`);
  const rates = Array.from({ length: rv.MAX_ITEM_TYPES }, (_, i) => new BN((values[i] ?? 0n).toString()));
  if (before.status === "closed") throw new Error("종료된 캠페인은 단가를 바꿀 수 없습니다");

  const wasActive = before.status === "active";
  if (wasActive) {
    await setIntake(false);
    console.log("접수 중지");
  }
  const signature = await admin.methods
    .updateRates(rates)
    .accountsStrict({ authority: authority.publicKey, campaign })
    .rpc();
  console.log(`단가 변경  tx ${signature}`);
  if (wasActive) {
    await setIntake(true);
    console.log("접수 재개");
  }
  await show("바뀐 단가");
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });

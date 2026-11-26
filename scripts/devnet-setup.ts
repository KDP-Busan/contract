/**
 * Devnet에 시연용 캠페인을 만든다: 테스트 토큰 발행 → 캠페인·볼트 생성 → 예산 예치 → 반납기 등록.
 * 이미 있는 것은 건너뛴다. 결과 주소는 deploy/devnet.json 에 적힌다.
 *
 * 실행 (WSL): npm run devnet:deploy   # 프로그램 배포 (처음 한 번)
 *            npm run devnet:setup
 */
import * as rv from "../sdk/return-vault";
import { setupDevnetCampaign } from "./lib/devnet";

async function main() {
  const { reader, campaign, config } = await setupDevnetCampaign(
    {
      rates: [100n, 150n, 0n, 0n, 0n, 0n, 0n, 0n], // 컵 100, 그릇 150
      budget: 10_000n,
      deviceLimit: 5_000n,
      graceSecs: 3600,
    },
    (text) => console.log(`  ${text}`),
  );
  const view = await rv.fetchCampaignView(reader, campaign);
  console.log(`\n캠페인 상태 ${view.status}, 볼트 잔액 ${view.vaultBalance}, 누적 지급 ${view.totalPaid}`);
  console.log(`탐색기: https://explorer.solana.com/address/${config.vault}?cluster=devnet`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });

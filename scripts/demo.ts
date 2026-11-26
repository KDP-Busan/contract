/**
 * 정산 흐름 시연.
 *
 * 카메라 인식은 "됐다고 가정한 값"으로 넣고, 그 뒤 과정을 실제 체인에서 순서대로 돌린다.
 *   QR로 지갑 연결 → 인식 결과 → 기기 화면 견적 → 승인 서버 정산 → 온체인 확정 → 화면·앱 표시 → 중복 거절
 *
 * 실행 (WSL):
 *   npm run demo:local                # 컵 2, 그릇 1
 *   npm run demo:local -- 컵 그릇 그릇   # 인식 결과를 바꿔서
 */
import { TOKEN_PROGRAM_ID, getAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { randomUUID } from "node:crypto";

import * as rv from "../sdk/return-vault";
import * as link from "../sdk/wallet-link";
import { BOWL_RATE, CUP_RATE, setupLocalCampaign } from "./lib/local-campaign";

// 재전송 시연에서 한도·잔액이 아니라 중복 검사에 걸리도록 넉넉하게 잡는다
const BUDGET = 10_000;
const DEVICE_LIMIT = 5_000;

const ITEM_WORDS: Record<string, number> = { 컵: 0, cup: 0, "0": 0, 그릇: 1, bowl: 1, "1": 1 };

const short = (key: PublicKey | string) => {
  const s = key.toString();
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
};

let stepNo = 0;
function step(who: string, what: string) {
  stepNo += 1;
  console.log(`\n[${stepNo}] ${who} — ${what}`);
}
const info = (text: string) => console.log(`    ${text}`);
function screen(title: string, lines: string[]) {
  console.log(`    ┌─ ${title}`);
  for (const line of lines) console.log(`    │  ${line}`);
  console.log("    └─");
}
const quoteLines = (lines: rv.QuoteLine[]) =>
  lines.map((l) => `${l.label} ${l.count}개 × ${l.unitAmount} = ${l.subtotal}`);

/** 카메라 인식 결과를 대신하는 값. 명령줄 인자가 없으면 컵 2, 그릇 1. */
function recognizedItems(): number[] {
  const words = process.argv.slice(2);
  if (words.length === 0) return [rv.ItemType.Cup, rv.ItemType.Cup, rv.ItemType.Bowl];
  if (words.length > rv.SETTLE_CHUNK_SIZE) throw new Error(`한 번에 ${rv.SETTLE_CHUNK_SIZE}개까지 입력`);
  return words.map((w) => {
    const itemType = ITEM_WORDS[w.toLowerCase()];
    if (itemType === undefined) throw new Error(`모르는 품목: ${w} (컵 / 그릇 중에서 입력)`);
    return itemType;
  });
}

async function main() {
  // ------------------------------------------------------------------ 준비
  const chain = await setupLocalCampaign({ budget: BUDGET, deviceLimit: DEVICE_LIMIT });
  const { connection, campaign, vault, deviceKey, settler, mint, server, reader } = chain;
  const visitor = Keypair.generate(); // 반납자 지갑 (앱 안에 있는 키)

  console.log(`네트워크 ${chain.rpcUrl}`);
  console.log(`프로그램 ${chain.programId.toBase58()}`);

  step("주최사", "테스트 토큰 발행, 캠페인·볼트 생성, 예산 예치, 반납기 등록");
  info(`캠페인 ${short(campaign)}  볼트 ${short(vault)}  승인 서버 ${short(settler.publicKey)}`);
  info(`단가: 컵 ${CUP_RATE}, 그릇 ${BOWL_RATE} (생성 후 변경 불가)  예치: ${BUDGET}`);
  info(`기기 ${short(deviceKey)}  누적 지급 한도 ${DEVICE_LIMIT}`);

  // ------------------------------------------------------------------ 지갑 연결
  step("승인 서버 → 기기 화면", "방문객용 세션을 열고 QR로 표시");
  const session = link.createLinkSession(campaign, deviceKey);
  const qrText = link.encodeLinkQr(session);
  screen("기기 화면", ["앱으로 QR을 찍어 받을 지갑을 연결하세요", `[QR] ${qrText.slice(0, 44)}…`]);

  step("방문객 앱", "QR을 찍고 지갑으로 서명해 승인 서버로 전송 (기기를 거치지 않음)");
  const scanned = link.decodeLinkQr(qrText);
  const request = await link.signLinkRequest(scanned, visitor.publicKey, link.signerFromSecretKey(visitor.secretKey));
  info(`요청: { sessionId: ${request.sessionId.slice(0, 8)}…, wallet: ${short(request.wallet)}, signature: ${request.signature.slice(0, 12)}… }`);

  step("승인 서버", "서명을 검증하고 세션에 수령 지갑을 연결");
  const recipient = link.verifyLinkRequest(session, request);
  screen("기기 화면", [`지갑 연결됨 · ${short(recipient)}`, "용기를 투입구에 넣어 주세요"]);
  try {
    // 누군가 요청을 가로채 자기 주소로 바꿔 보내도 서명이 맞지 않는다
    link.verifyLinkRequest(session, { ...request, wallet: Keypair.generate().publicKey.toBase58() });
    info("!! 바꿔치기한 주소가 통과함 — 있어서는 안 되는 결과");
    process.exitCode = 1;
  } catch (e) {
    info(`주소를 바꿔치기한 요청은 거절: ${(e as link.LinkError).code}`);
  }

  // ------------------------------------------------------------------ 인식 → 견적
  step("기기", "카메라 인식 (여기서는 인식됐다고 가정한 값)");
  const itemTypes = recognizedItems();
  info(`인식 결과: [${itemTypes.map((t) => rv.ITEM_LABELS[t]).join(", ")}]  → 품목 번호 [${itemTypes.join(", ")}]`);

  step("기기 화면", "체인에서 단가를 읽어 지급 예정 금액을 표시");
  const view = await rv.fetchCampaignView(reader, campaign);
  const quote = rv.quoteReturns(view.rates, itemTypes);
  info(`캠페인 상태 ${view.status}, 볼트 잔액 ${view.vaultBalance}`);
  screen("기기 화면", [
    `반납 완료 ${itemTypes.length}개`,
    ...quoteLines(quote.lines),
    `합계 ${quote.total} — 보상 처리 중…`,
  ]);

  // ------------------------------------------------------------------ 정산
  step("승인 서버", "반납 건마다 ID를 붙여 settle_returns 전송 (수령자 = 세션에 연결된 지갑)");
  const items = itemTypes.map((itemType) => ({ returnId: randomUUID(), itemType }));
  for (const i of items) info(`return_id ${i.returnId}  ${rv.ITEM_LABELS[i.itemType]}`);

  // 화면과 앱은 정산 전에 미리 이벤트를 구독해 둔다
  const waitNotice = (filter: Parameters<typeof rv.onReturnsSettled>[1]) => {
    let stop: () => Promise<void> = async () => {};
    const notice = new Promise<rv.SettlementNotice | null>((resolve) => {
      stop = rv.onReturnsSettled(reader, filter, resolve);
      setTimeout(() => resolve(null), 20_000);
    });
    return { notice, stop: () => stop() };
  };
  const onDevice = waitNotice({ deviceKey });
  const onApp = waitNotice({ recipient });

  const settleParams = { campaign, deviceKey, recipient, items, tokenProgram: TOKEN_PROGRAM_ID };
  const { signature } = await rv.settleReturns(server, settleParams);
  const tx = await connection.getTransaction(signature, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  info(`트랜잭션 ${short(signature)}  연산 ${tx?.meta?.computeUnitsConsumed ?? "?"} CU`);
  info("프로그램이 한 일 (한 트랜잭션, 하나라도 실패하면 전부 취소):");
  info("  1) 서명자 = 캠페인의 승인 서버인지, 기기가 등록·활성인지 확인");
  info(`  2) 단가 × 개수 계산 → ${quote.total}, 서버가 보낸 expected_total과 일치 확인`);
  info(`  3) 기기 한도·볼트 잔액 확인`);
  info(`  4) Receipt 계정 ${items.length}개 생성 (이미 있으면 거절)`);
  info(`  5) 볼트 → 반납자 토큰 계정으로 ${quote.total} 이체`);

  // ------------------------------------------------------------------ 확정 → 표시
  step("기기 화면 · 방문객 앱", "온체인 확정 이벤트(ReturnsSettled)를 받아 표시 전환");
  const [deviceNotice, appNotice] = await Promise.all([onDevice.notice, onApp.notice]);
  await Promise.all([onDevice.stop(), onApp.stop()]);
  if (deviceNotice) {
    const mine = items.every((i) => deviceNotice.returnIdHashes.includes(rv.returnIdHex(i.returnId)));
    screen("기기 화면", [
      "지급 완료",
      ...quoteLines(deviceNotice.lines),
      `합계 ${deviceNotice.total}  (남은 예산 ${deviceNotice.vaultBalance})`,
    ]);
    info(`이벤트의 반납 ID가 화면이 기다리던 ${items.length}건과 일치: ${mine ? "예" : "아니오"}`);
  } else {
    info("이벤트를 받지 못함 → fetchSettledMap으로 Receipt를 직접 확인해 전환");
  }
  if (appNotice) {
    screen("방문객 앱 알림", [
      `보상 ${appNotice.total} 토큰이 들어왔습니다`,
      ...quoteLines(appNotice.lines),
      `트랜잭션 ${short(appNotice.signature)}`,
    ]);
  }

  step("방문객 앱", "내 지갑 잔액과 지급 내역 조회");
  const visitorAta = getAssociatedTokenAddressSync(mint, recipient);
  const balance = (await getAccount(connection, visitorAta, "confirmed")).amount;
  const history = await rv.fetchReceiptsByRecipient(reader, recipient, campaign);
  screen(`방문객 앱 (지갑 ${short(recipient)})`, [
    `잔액 ${balance}`,
    ...history.map((r) => `${r.settledAt.toLocaleTimeString("ko-KR")}  ${r.label}  +${r.amount}`),
  ]);

  // ------------------------------------------------------------------ 중복 방지
  step("승인 서버", "같은 반납 ID를 다시 보내 본다 (응답 유실 후 재전송 상황)");
  try {
    await rv.settleReturns(server, settleParams);
    info("!! 두 번 지급됨 — 있어서는 안 되는 결과");
    process.exitCode = 1;
  } catch (e: any) {
    const text = `${e?.message ?? ""} ${(e?.logs ?? []).join(" ")}`;
    const code = text.match(/Error Code: (\w+)/)?.[1] ?? text.match(/ReturnAlreadySettled/)?.[0] ?? "오류";
    const after = (await getAccount(connection, visitorAta, "confirmed")).amount;
    info(`거절됨: ${code}  → 잔액 그대로 ${after}`);
  }
  const settled = await rv.fetchSettledMap(reader, campaign, deviceKey, items.map((i) => i.returnId));
  info(`재시도 전 확인용 fetchSettledMap: ${[...settled.values()].filter(Boolean).length}/${items.length}건 지급 완료`);

  // ------------------------------------------------------------------ 현황
  step("주최사", "볼트 현황");
  const final = await rv.fetchCampaignView(reader, campaign);
  info(`예치 ${final.totalDeposited}  지급 ${final.totalPaid}  잔액 ${final.vaultBalance}`);
  info(`누적 반납: 컵 ${final.returnsByType[0]}개, 그릇 ${final.returnsByType[1]}개`);
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });

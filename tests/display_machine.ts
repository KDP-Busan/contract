import { assert } from "chai";

import {
  type CampaignInfo,
  DELAY_AFTER_MS,
  DONE_AFTER_MS,
  type DisplayEvent,
  type DisplayState,
  formatAmount,
  initialState,
  quoteOf,
  reduce,
  rewardBlock,
  showsFault,
} from "../display/src/machine";
import { returnIdHex } from "../sdk/return-vault";
import { render } from "../display/src/view";

describe("display machine (기기 화면 상태)", () => {
  const T0 = 1_800_000_000_000;
  const campaign: CampaignInfo = {
    status: "active",
    rates: [100n, 150n, 0n, 0n, 0n, 0n, 0n, 0n],
    vaultBalance: 2000n,
    decimals: 0,
  };
  const session = (id: string, ttlSecs = 120): DisplayEvent => ({
    type: "session",
    sessionId: id,
    qr: `returnvault://link?s=${id}`,
    expiresAt: T0 / 1000 + ttlSecs,
  });
  const run = (events: DisplayEvent[], from: DisplayState = initialState) => events.reduce(reduce, from);
  const ready = run([{ type: "connection", online: true }, { type: "campaign", campaign }, session("a")]);
  const ids = ["r1", "r2", "r3"];
  const recognized: DisplayEvent = { type: "recognized", itemTypes: [0, 0, 1], returnIds: ids, now: T0 };
  const settled = (returnIds: string[], now = T0 + 2000): Extract<DisplayEvent, { type: "settled" }> => ({
    type: "settled",
    returnIdHashes: returnIds.map(returnIdHex),
    signature: "sig",
    vaultBalance: 1650n,
    now,
  });

  it("연결 → 인식 → 온체인 확정 순서로 지급 완료까지 간다", () => {
    let s = reduce(ready, { type: "linked", wallet: "WALLET", now: T0 });
    assert.equal(s.screen.kind, "linked");

    s = reduce(s, recognized);
    assert.equal(s.screen.kind, "processing");
    assert.equal(quoteOf(s, [0, 0, 1])!.total, 350n);

    s = reduce(s, settled(ids));
    assert.deepInclude(s.screen, { kind: "paid", signature: "sig", wallet: "WALLET" });
    assert.equal(s.campaign!.vaultBalance, 1650n);
  });

  it("체인 확정 없이는 시간이 지나도 지급 완료가 되지 않고 지연 안내로 바뀐다", () => {
    let s = run([{ type: "linked", wallet: "WALLET", now: T0 }, recognized], ready);
    s = reduce(s, { type: "tick", now: T0 + DELAY_AFTER_MS - 1 });
    assert.deepInclude(s.screen, { kind: "processing", delayed: false });
    s = reduce(s, { type: "tick", now: T0 + DELAY_AFTER_MS });
    assert.deepInclude(s.screen, { kind: "processing", delayed: true });
    s = reduce(s, { type: "tick", now: T0 + 10 * 60_000 });
    assert.equal(s.screen.kind, "processing");
    // 늦게라도 확정되면 지급 완료
    assert.equal(reduce(s, settled(ids, T0 + 11 * 60_000)).screen.kind, "paid");
  });

  it("여러 트랜잭션으로 나뉜 정산은 전부 확정돼야 지급 완료다", () => {
    let s = run([{ type: "linked", wallet: "WALLET", now: T0 }, recognized], ready);
    s = reduce(s, settled(["r1", "r2"]));
    assert.equal(s.screen.kind, "processing");
    assert.lengthOf((s.screen as { pending: string[] }).pending, 1);
    assert.equal(reduce(s, settled(["r3"])).screen.kind, "paid");
  });

  it("남의 반납 건이 확정된 것은 무시한다", () => {
    const s = run([{ type: "linked", wallet: "WALLET", now: T0 }, recognized], ready);
    assert.equal(reduce(s, settled(["other"])).screen.kind, "processing");
  });

  it("단가 갱신과 수거 이벤트 재전송 뒤에도 실제 지급 합계를 유지한다", () => {
    let s = run([{ type: "linked", wallet: "WALLET", now: T0 }, recognized], ready);
    const first = returnIdHex(ids[0]);
    const second = returnIdHex(ids[1]);
    const third = returnIdHex(ids[2]);
    s = reduce(s, { ...settled([ids[0]]), amounts: new Map([[first, 100n]]) });
    s = reduce(s, recognized);
    assert.deepInclude(s.screen, { itemTypes: [0, 0, 1] });
    s = reduce(s, { ...settled(ids.slice(1)), amounts: new Map([[second, 100n], [third, 150n]]) });
    s = reduce(s, { type: "campaign", campaign: { ...campaign, rates: [500n, 600n] } });
    assert.deepInclude(s.screen, { kind: "paid", total: 350n });
    assert.include(render(s, { unit: "토큰", mock: false }), "+350</span>");
  });

  it("지갑 없이 투입하면 수령 QR을 띄우고, 연결되면 처리 중으로 넘어간다", () => {
    let s = reduce(ready, recognized);
    assert.equal(s.screen.kind, "claim");
    s = reduce(s, session("a", 300)); // 같은 세션의 유효 시간 연장
    assert.equal(s.screen.kind, "claim");
    s = reduce(s, { type: "linked", wallet: "WALLET", now: T0 + 5000 });
    assert.deepInclude(s.screen, { kind: "processing", since: T0 + 5000 });
    assert.equal(reduce(s, settled(ids)).screen.kind, "paid");
  });

  it("투입 → 인식 중 → 개수와 QR → 연결 → 지급 완료 순서로 간다", () => {
    let s = reduce(ready, { type: "scanning", now: T0 });
    assert.equal(s.screen.kind, "scanning");
    s = reduce(s, recognized);
    assert.equal(s.screen.kind, "claim");
    assert.equal(quoteOf(s, [0, 0, 1])!.total, 350n);
    s = reduce(s, { type: "linked", wallet: "WALLET", now: T0 + 3000 });
    assert.equal(s.screen.kind, "processing");
    assert.equal(reduce(s, settled(ids)).screen.kind, "paid");
  });

  it("인식 결과가 오지 않으면 인식 중 화면은 대기로 돌아간다", () => {
    let s = reduce(ready, { type: "scanning", now: T0 });
    s = reduce(s, { type: "tick", now: T0 + 19_000 });
    assert.equal(s.screen.kind, "scanning");
    s = reduce(s, { type: "tick", now: T0 + 20_000 });
    assert.equal(s.screen.kind, "idle");
  });

  it("기기 고장 중에는 사용 중지 화면을 띄우고, 풀리면 돌아온다", () => {
    let s = reduce(ready, { type: "fault", code: "binMissing" });
    assert.isTrue(showsFault(s));
    s = reduce(s, { type: "faultCleared" });
    assert.isFalse(showsFault(s));
    assert.equal(s.screen.kind, "idle");
  });

  it("고장이 나도 이미 수거한 건의 QR·정산·지급 화면은 끝까지 보여 준다", () => {
    let s = reduce(ready, recognized); // 수거 완료 → 개수와 QR
    s = reduce(s, { type: "fault", code: "jam" });
    assert.isFalse(showsFault(s), "QR 화면 유지");
    s = reduce(s, { type: "linked", wallet: "WALLET", now: T0 });
    assert.isFalse(showsFault(s), "처리 중 화면 유지");
    s = reduce(s, settled(ids));
    assert.equal(s.screen.kind, "paid");
    assert.isFalse(showsFault(s));
    s = reduce(s, { type: "tick", now: T0 + 2000 + DONE_AFTER_MS });
    assert.isTrue(showsFault(s), "지급 완료가 끝나면 사용 중지 화면");
  });

  it("수거를 확인하지 못하면 다시 넣으라는 안내를 잠깐 띄운다", () => {
    let s = reduce(ready, { type: "scanning", now: T0 });
    s = reduce(s, { type: "notice", code: "notDropped", now: T0 + 3000 });
    assert.deepInclude(s.screen, { kind: "notice", code: "notDropped" });
    s = reduce(s, { type: "tick", now: T0 + 3000 + DONE_AFTER_MS });
    assert.equal(s.screen.kind, "idle");
    // 이미 수거된 건이 있으면 안내 때문에 QR 화면이 사라지지 않는다
    const claim = reduce(ready, recognized);
    assert.equal(reduce(claim, { type: "notice", code: "notDropped", now: T0 }).screen.kind, "claim");
  });

  it("수령 QR이 만료되면 보상 없이 끝난다", () => {
    let s = reduce(ready, recognized);
    s = reduce(s, { type: "tick", now: T0 + 121_000 });
    assert.deepInclude(s.screen, { kind: "noReward", reason: "unclaimed", count: 3 });
  });

  it("처리 중에 더 넣으면 한 화면에 합쳐진다", () => {
    let s = run([{ type: "linked", wallet: "WALLET", now: T0 }, recognized], ready);
    s = reduce(s, { type: "recognized", itemTypes: [1], returnIds: ["r4"], now: T0 + 1000 });
    assert.deepInclude(s.screen, { kind: "processing", since: T0 });
    assert.deepEqual((s.screen as { itemTypes: number[] }).itemTypes, [0, 0, 1, 1]);
    s = reduce(s, settled(ids));
    assert.equal(s.screen.kind, "processing");
    assert.equal(reduce(s, settled(["r4"])).screen.kind, "paid");
  });

  it("지급 완료 화면은 일정 시간 뒤 대기로 돌아가고, 새 세션이면 지갑 연결이 풀린다", () => {
    let s = run([{ type: "linked", wallet: "WALLET", now: T0 }, recognized, settled(ids)], ready);
    s = reduce(s, session("b"));
    assert.deepInclude(s.screen, { kind: "paid", wallet: "WALLET" }, "지급 완료 화면은 받은 지갑과 함께 끝까지 보여준다");
    assert.isNull(s.wallet);
    s = reduce(s, { type: "tick", now: T0 + 2000 + DONE_AFTER_MS });
    assert.equal(s.screen.kind, "idle");
    assert.equal(s.session!.sessionId, "b");
  });

  it("대기 중 세션이 만료되면 QR과 지갑 연결을 지운다", () => {
    let s = reduce(ready, { type: "linked", wallet: "WALLET", now: T0 });
    s = reduce(s, { type: "tick", now: T0 + 121_000 });
    assert.equal(s.screen.kind, "idle");
    assert.isNull(s.session);
    assert.isNull(s.wallet);
  });

  it("보상을 줄 수 없는 캠페인 상태를 알려준다", () => {
    assert.isNull(rewardBlock(ready));
    assert.equal(rewardBlock(reduce(ready, { type: "campaign", campaign: { ...campaign, status: "intakePaused" } })), "closed");
    assert.equal(rewardBlock(reduce(ready, { type: "campaign", campaign: { ...campaign, vaultBalance: 149n } })), "budget");
    const s = reduce(ready, { type: "noReward", count: 2, reason: "budget", now: T0 });
    assert.deepInclude(s.screen, { kind: "noReward", count: 2, reason: "budget" });
  });

  it("개수가 맞지 않는 인식 이벤트는 무시한다", () => {
    assert.strictEqual(reduce(ready, { type: "recognized", itemTypes: [0, 1], returnIds: ["x"], now: T0 }), ready);
    assert.strictEqual(reduce(ready, { type: "recognized", itemTypes: [], returnIds: [], now: T0 }), ready);
  });

  it("금액을 소수 자릿수에 맞춰 표시한다", () => {
    assert.equal(formatAmount(350n, 0), "350");
    assert.equal(formatAmount(1234500n, 2), "12,345");
    assert.equal(formatAmount(1234567n, 2), "12,345.67");
    assert.equal(formatAmount(1500000n, 6), "1.5");
    assert.equal(formatAmount(0n, 6), "0");
  });
});

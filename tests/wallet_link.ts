import { Keypair } from "@solana/web3.js";
import { assert } from "chai";

import {
  LINK_TTL_SECS,
  LinkError,
  type LinkErrorCode,
  createLinkSession,
  decodeLinkQr,
  encodeLinkQr,
  signLinkRequest,
  signerFromSecretKey,
  verifyLinkRequest,
  walletBrowseUrl,
} from "../sdk/wallet-link";

describe("wallet-link (수령 지갑 연결)", () => {
  const campaign = Keypair.generate().publicKey;
  const deviceKey = Keypair.generate().publicKey;
  const visitor = Keypair.generate();
  const other = Keypair.generate();
  const now = 1_800_000_000;
  const session = createLinkSession(campaign, deviceKey, LINK_TTL_SECS, now);
  const sign = (kp: Keypair) => signerFromSecretKey(kp.secretKey);

  function expectLinkError(fn: () => unknown, code: LinkErrorCode) {
    try {
      fn();
    } catch (e) {
      assert.instanceOf(e, LinkError);
      assert.equal((e as LinkError).code, code);
      return;
    }
    assert.fail(`${code} 오류가 나야 하는데 통과했습니다`);
  }

  it("세션 ID는 매번 다르고 만료 시각이 붙는다", () => {
    const again = createLinkSession(campaign, deviceKey, LINK_TTL_SECS, now);
    assert.match(session.sessionId, /^[0-9a-f]{32}$/);
    assert.notEqual(session.sessionId, again.sessionId);
    assert.equal(session.expiresAt, now + LINK_TTL_SECS);
  });

  it("QR 문자열로 바꿨다가 다시 읽으면 같은 세션이다", () => {
    for (const base of [undefined, "https://app.example/link", "https://app.example/link?lang=ko"]) {
      const decoded = decodeLinkQr(encodeLinkQr(session, base));
      assert.equal(decoded.sessionId, session.sessionId);
      assert.isTrue(decoded.campaign.equals(campaign));
      assert.isTrue(decoded.deviceKey.equals(deviceKey));
      assert.equal(decoded.expiresAt, session.expiresAt);
    }
  });

  it("연결용이 아닌 QR은 거절한다", () => {
    for (const text of ["hello", "https://example.com/?v=2&s=abc", encodeLinkQr(session).replace(/c=[^&]+/, "c=xyz")]) {
      expectLinkError(() => decodeLinkQr(text), "badQr");
    }
  });

  it("지갑이 서명한 요청은 검증을 통과하고 그 지갑을 돌려준다", async () => {
    const scanned = decodeLinkQr(encodeLinkQr(session));
    const request = await signLinkRequest(scanned, visitor.publicKey, sign(visitor), now + 10);
    const wallet = verifyLinkRequest(session, JSON.parse(JSON.stringify(request)), now + 11);
    assert.isTrue(wallet.equals(visitor.publicKey));
  });

  it("남의 지갑 주소로 바꿔치기하면 서명이 맞지 않는다", async () => {
    const request = await signLinkRequest(session, visitor.publicKey, sign(visitor), now);
    expectLinkError(() => verifyLinkRequest(session, { ...request, wallet: other.publicKey.toBase58() }, now), "badSignature");
    // 주소만 넣고 다른 키로 서명한 경우
    const forged = await signLinkRequest(session, visitor.publicKey, sign(other), now);
    expectLinkError(() => verifyLinkRequest(session, forged, now), "badSignature");
  });

  it("다른 세션·다른 기기용 서명은 다시 쓸 수 없다", async () => {
    const request = await signLinkRequest(session, visitor.publicKey, sign(visitor), now);
    const next = createLinkSession(campaign, deviceKey, LINK_TTL_SECS, now);
    expectLinkError(() => verifyLinkRequest(next, request, now), "sessionMismatch");
    // 세션 ID만 맞춰도 서명한 내용(기기)이 다르면 통과하지 못한다
    const otherDevice = { ...session, deviceKey: Keypair.generate().publicKey };
    expectLinkError(() => verifyLinkRequest(otherDevice, request, now), "badSignature");
  });

  it("만료된 세션은 앱에서도 서버에서도 거절한다", async () => {
    const late = session.expiresAt + 1;
    try {
      await signLinkRequest(session, visitor.publicKey, sign(visitor), late);
      assert.fail("만료된 QR에 서명했습니다");
    } catch (e) {
      assert.equal((e as LinkError).code, "expired");
    }
    const request = await signLinkRequest(session, visitor.publicKey, sign(visitor), now);
    expectLinkError(() => verifyLinkRequest(session, request, late), "expired");
  });

  it("연결 페이지 주소를 지갑 앱에서 여는 주소로 감싸도 세션이 그대로 남는다", () => {
    const page = encodeLinkQr(session, "https://app.example/link.html?kiosk=https%3A%2F%2Fapi.example");
    for (const [wallet, prefix] of [
      ["phantom", "https://phantom.com/ul/browse/"],
      ["solflare", "https://solflare.com/ul/v1/browse/"],
    ] as const) {
      const url = walletBrowseUrl(wallet, page);
      assert.isTrue(url.startsWith(prefix));
      const [target, ref] = url.slice(prefix.length).split("?ref=");
      assert.equal(decodeURIComponent(ref), "https://app.example");
      // 지갑 앱이 열어 주는 주소 = 원래 연결 페이지 주소
      assert.equal(decodeURIComponent(target), page);
      assert.equal(decodeLinkQr(decodeURIComponent(target)).sessionId, session.sessionId);
    }
  });

  it("형식이 깨진 주소나 서명은 거절한다", async () => {
    const request = await signLinkRequest(session, visitor.publicKey, sign(visitor), now);
    expectLinkError(() => verifyLinkRequest(session, { ...request, wallet: "not-a-key" }, now), "badWallet");
    expectLinkError(() => verifyLinkRequest(session, { ...request, signature: "zz" }, now), "badSignature");
    expectLinkError(() => verifyLinkRequest(session, { ...request, signature: request.signature.slice(2) }, now), "badSignature");
  });
});

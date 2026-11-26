/**
 * 수령 지갑 연결.
 *
 *   기기 화면: 세션 QR 표시            encodeLinkQr
 *   방문객 앱: QR을 찍고 지갑으로 서명    decodeLinkQr → signLinkRequest
 *   승인 서버: 서명을 검증해 세션에 지갑 연결  verifyLinkRequest
 *
 * 지갑 주소는 기기를 거치지 않고 앱에서 서버로 바로 간다. 그래서 기기가 조작돼도
 * 수령자를 바꿔치기할 수 없다. Anchor에 의존하지 않으므로 앱에서 가볍게 쓸 수 있다.
 */
import { ed25519 } from "@noble/curves/ed25519";
import { PublicKey } from "@solana/web3.js";

/** QR에 담는 주소의 앞부분. 웹앱이면 "https://앱주소/link"로 바꿔 쓰면 휴대폰 카메라로도 열린다. */
export const LINK_QR_BASE = "returnvault://link";
/** 투입 전 연결용 세션의 기본 유효 시간(초). */
export const LINK_TTL_SECS = 120;

export interface LinkSession {
  /** 서버가 만든 일회용 ID (16바이트, 16진수 32자). */
  sessionId: string;
  campaign: PublicKey;
  deviceKey: PublicKey;
  /** 만료 시각 (유닉스 초). */
  expiresAt: number;
}

/** 앱이 서버로 보내는 연결 요청. JSON으로 그대로 보낼 수 있다. */
export interface LinkRequest {
  sessionId: string;
  /** 보상을 받을 지갑 주소 (base58). */
  wallet: string;
  /** linkMessage에 대한 지갑 서명 (16진수 128자). */
  signature: string;
}

export type LinkErrorCode = "badQr" | "sessionMismatch" | "expired" | "badWallet" | "badSignature";

export class LinkError extends Error {
  readonly code: LinkErrorCode;
  constructor(code: LinkErrorCode, message: string) {
    super(message);
    this.name = "LinkError";
    this.code = code;
  }
}

const nowSecs = () => Math.floor(Date.now() / 1000);
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
function fromHex(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** 서버: 기기 앞에 선 방문객 한 명을 위한 세션을 만든다. */
export function createLinkSession(
  campaign: PublicKey,
  deviceKey: PublicKey,
  ttlSecs: number = LINK_TTL_SECS,
  now: number = nowSecs(),
): LinkSession {
  const id = new Uint8Array(16);
  globalThis.crypto.getRandomValues(id);
  return { sessionId: toHex(id), campaign, deviceKey, expiresAt: now + ttlSecs };
}

/** 기기 화면: 세션을 QR에 넣을 문자열로 바꾼다. */
export function encodeLinkQr(session: LinkSession, base: string = LINK_QR_BASE): string {
  const query = new URLSearchParams({
    v: "1",
    s: session.sessionId,
    c: session.campaign.toBase58(),
    d: session.deviceKey.toBase58(),
    e: String(session.expiresAt),
  });
  return `${base}${base.includes("?") ? "&" : "?"}${query}`;
}

/** 방문객 앱: QR 문자열에서 세션을 읽는다. 형식이 틀리면 LinkError("badQr"). */
export function decodeLinkQr(text: string): LinkSession {
  const bad = (why: string) => new LinkError("badQr", `연결용 QR이 아닙니다 (${why})`);
  const at = text.indexOf("?");
  if (at < 0) throw bad("형식");
  const query = new URLSearchParams(text.slice(at + 1));
  if (query.get("v") !== "1") throw bad("버전");
  const sessionId = query.get("s") ?? "";
  if (!/^[0-9a-f]{32}$/.test(sessionId)) throw bad("세션");
  const expiresAt = Number(query.get("e"));
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) throw bad("만료 시각");
  try {
    return {
      sessionId,
      campaign: new PublicKey(query.get("c") ?? ""),
      deviceKey: new PublicKey(query.get("d") ?? ""),
      expiresAt,
    };
  } catch {
    throw bad("주소");
  }
}

/**
 * 지갑이 서명하는 메시지. 지갑 앱 화면에 그대로 보인다.
 * 세션·기기·지갑·만료 시각이 모두 들어 있어 다른 세션이나 다른 지갑에 다시 쓸 수 없다.
 */
export function linkMessage(session: LinkSession, wallet: PublicKey): Uint8Array {
  return new TextEncoder().encode(
    [
      "return_vault wallet link v1",
      `campaign: ${session.campaign.toBase58()}`,
      `device: ${session.deviceKey.toBase58()}`,
      `session: ${session.sessionId}`,
      `wallet: ${wallet.toBase58()}`,
      `expires: ${session.expiresAt}`,
    ].join("\n"),
  );
}

/**
 * 방문객 앱: 연결 요청을 만든다.
 * signMessage에는 지갑 어댑터의 signMessage를 그대로 넘긴다.
 */
export async function signLinkRequest(
  session: LinkSession,
  wallet: PublicKey,
  signMessage: (message: Uint8Array) => Promise<Uint8Array> | Uint8Array,
  now: number = nowSecs(),
): Promise<LinkRequest> {
  if (now > session.expiresAt) throw new LinkError("expired", "QR이 만료되었습니다. 화면의 새 QR을 찍어 주세요");
  const signature = await signMessage(linkMessage(session, wallet));
  return { sessionId: session.sessionId, wallet: wallet.toBase58(), signature: toHex(signature) };
}

/**
 * 승인 서버: 연결 요청을 검증하고 수령 지갑을 돌려준다. 문제가 있으면 LinkError.
 * 한 세션에 지갑 하나만 받는 것(먼저 온 요청 우선)은 서버가 세션 저장소에서 지킨다.
 */
export function verifyLinkRequest(session: LinkSession, request: LinkRequest, now: number = nowSecs()): PublicKey {
  if (request.sessionId !== session.sessionId) {
    throw new LinkError("sessionMismatch", "이 기기의 현재 세션이 아닙니다");
  }
  if (now > session.expiresAt) throw new LinkError("expired", "세션이 만료되었습니다");

  let wallet: PublicKey;
  try {
    wallet = new PublicKey(request.wallet);
  } catch {
    throw new LinkError("badWallet", "지갑 주소가 올바르지 않습니다");
  }

  const signature = fromHex(request.signature ?? "");
  let valid = false;
  if (signature && signature.length === 64) {
    try {
      valid = ed25519.verify(signature, linkMessage(session, wallet), wallet.toBytes());
    } catch {
      valid = false;
    }
  }
  if (!valid) throw new LinkError("badSignature", "지갑 서명이 맞지 않습니다");
  return wallet;
}

export type WalletApp = "phantom" | "solflare";

/**
 * 연결 페이지 주소를 지갑 앱의 내장 브라우저에서 열게 하는 주소(유니버설 링크).
 * 휴대폰 기본 카메라로 QR을 찍으면 일반 브라우저가 열리는데, 거기에는 지갑이 없다.
 * 이 주소로 넘기면 지갑 앱 안에서 같은 페이지가 열려 바로 서명할 수 있다.
 */
export function walletBrowseUrl(wallet: WalletApp, pageUrl: string): string {
  const target = encodeURIComponent(pageUrl);
  const ref = encodeURIComponent(new URL(pageUrl).origin);
  return wallet === "phantom"
    ? `https://phantom.com/ul/browse/${target}?ref=${ref}`
    : `https://solflare.com/ul/v1/browse/${target}?ref=${ref}`;
}

/** 테스트·시연용: 비밀키(64바이트 또는 시드 32바이트)로 signMessage를 흉내 낸다. */
export function signerFromSecretKey(secretKey: Uint8Array) {
  return (message: Uint8Array) => ed25519.sign(message, secretKey.slice(0, 32));
}

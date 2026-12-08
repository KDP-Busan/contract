/**
 * 기기 + 승인 서버 역할을 하는 시연용 시뮬레이터.
 *
 * 실제 서버가 생기기 전까지 기기 화면(display/)과 방문객 앱이 붙어 볼 상대다.
 * 로컬 체인에 캠페인을 만들고, 화면에는 이벤트를 흘려 주고, 정산은 실제 트랜잭션으로 보낸다.
 *
 *   GET  /config      화면이 볼 체인 주소 { rpcUrl, campaign, deviceKey, unit }
 *   GET  /events      화면용 이벤트 스트림 (SSE): session / linked / recognized / noReward / reset
 *   POST /link        방문객 앱의 지갑 연결 요청 (sdk/wallet-link.ts 의 LinkRequest)
 *   POST /scanning    용기가 들어와 카메라가 인식을 시작함 (화면에 "인식 중")
 *   POST /recognize   카메라 인식·낙하 확인 결과 { itemTypes: number[], scanMs?, delayMs? }
 *   POST /reset       현재 방문객 세션을 끝내고 새 QR
 *   POST /device/poll   제어 보드: 센서 상태 보고 → 열 칸 받기 (scripts/lib/bays.ts 의 DeviceReport / DeviceReply)
 *   POST /device/frame  카메라 보드: JPEG 한 장 (칸에 용기가 있는지 서버가 판단)
 *   GET  /device/status 기기 연결·칸 상태 점검용
 *   POST /sim/scan    가상의 방문객이 QR을 찍고 지갑으로 서명 (앱 대신)
 *   POST /sim/intake  { open: boolean } 캠페인 접수 중지/재개
 *
 * 실행: npm run display:local (WSL)
 */
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { utils } from "@anchor-lang/core";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";

import * as rv from "../sdk/return-vault";
import {
  LINK_TTL_SECS,
  LinkError,
  type LinkRequest,
  type LinkSession,
  createLinkSession,
  encodeLinkQr,
  signLinkRequest,
  signerFromSecretKey,
  verifyLinkRequest,
  type WalletApp,
  walletBrowseUrl,
} from "../sdk/wallet-link";
import { BAY_LABELS, BayController, type DeviceReport } from "./lib/bays";
import { AdmissionQuote } from "./lib/admission-quote";
import { loadDevnetKioskCampaign } from "./lib/devnet";
import { ReturnJournal, type ReturnRecord, type Visit } from "./lib/journal";
import { PresenceDetector, parseRois } from "./lib/presence";
import { setupLocalCampaign } from "./lib/local-campaign";

const PORT = Number(process.env.KIOSK_PORT ?? 8787);
const HOST = process.env.KIOSK_HOST ?? "127.0.0.1";
/** KIOSK_CHAIN=devnet 이면 deploy/devnet.json 의 캠페인에 붙는다. 기본은 로컬 체인에 새로 만든다. */
const ON_DEVNET = process.env.KIOSK_CHAIN === "devnet";
/** 이 서버가 밖에서 보이는 주소 (터널·배포 주소). 주면 QR이 이 주소의 연결 페이지를 가리킨다. */
const PUBLIC_URL = process.env.PUBLIC_URL?.replace(/\/$/, "");
/**
 * 터널 프로그램의 출력 파일. 무료 터널은 주소가 주기적으로 바뀌므로, 이 파일에서 가장 최근 주소를 읽어 QR에 넣는다.
 * 주소가 바뀌면 화면의 QR도 새 주소로 다시 그린다.
 */
const TUNNEL_LOG = process.env.TUNNEL_LOG;
const TUNNEL_URL_PATTERN = /https:\/\/[a-z0-9.-]+\.lhr\.life/g;
function publicUrl(): string | undefined {
  if (TUNNEL_LOG && existsSync(TUNNEL_LOG)) {
    const found = readFileSync(TUNNEL_LOG, "utf8").match(TUNNEL_URL_PATTERN);
    if (found) return found[found.length - 1];
  }
  return PUBLIC_URL;
}
/** QR에 담기는 지갑 연결 페이지 주소. 휴대폰에서 열리려면 휴대폰이 접속할 수 있는 주소여야 한다. */
const linkPageBase = () => process.env.LINK_PAGE_URL ?? (publicUrl() ? `${publicUrl()}/link.html` : "http://localhost:5173/link.html");
/**
 * 조작용 주소(/events, /recognize, /reset, /sim/*)를 지키는 토큰. 밖에 공개할 때는 반드시 켠다.
 * 공개되는 것은 연결 페이지와 GET /config, POST /link 뿐이다.
 */
const TOKEN = process.env.KIOSK_TOKEN?.trim() ?? "";
/**
 * 제어 보드와 카메라 보드가 /device/* 를 부를 때 쓰는 토큰. 펌웨어의 config.h 에 같은 값을 넣는다.
 * 조작용 토큰과 따로 둬서, 보드에서 값이 새도 화면·조작 주소는 못 쓰게 한다.
 */
const DEVICE_TOKEN = process.env.DEVICE_TOKEN?.trim() ?? "";
/** 카메라 사진 한 장의 최대 크기. */
const MAX_FRAME_BYTES = 400_000;
const PROTECTED = new Set(["GET /device/status", "GET /events", "POST /scanning", "POST /recognize", "POST /reset", "POST /recover-claim", "POST /resolve-drop", "POST /sim/scan", "POST /sim/intake", "POST /api/test/issue-claim"]);

function matchesToken(provided: unknown, token: string): boolean {
  if (typeof provided !== "string") return false;
  const input = Buffer.from(provided);
  const expected = Buffer.from(token);
  return input.length === expected.length && timingSafeEqual(input, expected);
}
/** npm run display:build 결과물. 있으면 이 서버가 화면과 연결 페이지를 직접 내준다. */
const STATIC_DIR = join(__dirname, "..", "display", "dist");
/** 선택: reusable-app 빌드 결과물(dist/). 지정하면 같은 HTTPS 출처에서 모바일 앱과 정산 API를 함께 서빙한다. */
const APP_DIST_DIR = process.env.APP_DIST_DIR?.trim() ? resolve(process.env.APP_DIST_DIR.trim()) : null;
const APP_SPA_ROUTES = new Set(["/", "/claim", "/locations", "/history", "/test-qr"]);
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
};

/** 압축해 둔 파일. 터널이 느려서 스크립트를 압축하지 않으면 휴대폰에서 한참 걸린다. */
const gzipCache = new Map<string, { mtime: number; body: Buffer }>();

function serveFromDir(
  dir: string,
  relPath: string,
  acceptsGzip: boolean,
  response: ServerResponse,
  extraHeaders: Record<string, string> = {},
): boolean {
  const dirRoot = resolve(dir);
  const dirPrefix = dirRoot.endsWith(sep) ? dirRoot : `${dirRoot}${sep}`;
  const file = normalize(join(dirRoot, relPath));
  if (!file.startsWith(dirPrefix) || !existsSync(file) || !statSync(file).isFile()) return false;
  const headers: Record<string, string> = {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    // 이름에 해시가 붙은 자산은 바뀌지 않으므로 오래 캐시한다
    "cache-control": relPath.startsWith("/assets/") || relPath.startsWith("assets/")
      ? "public, max-age=31536000, immutable"
      : "no-cache",
    ...extraHeaders,
  };
  if (!acceptsGzip) {
    response.writeHead(200, headers);
    response.end(readFileSync(file));
    return true;
  }
  const mtime = statSync(file).mtimeMs;
  let cached = gzipCache.get(file);
  if (!cached || cached.mtime !== mtime) {
    cached = { mtime, body: gzipSync(readFileSync(file)) };
    gzipCache.set(file, cached);
  }
  response.writeHead(200, { ...headers, "content-encoding": "gzip", vary: "accept-encoding" });
  response.end(cached.body);
  return true;
}

function serveStatic(pathname: string, acceptsGzip: boolean, response: ServerResponse): boolean {
  const clean = pathname.replace(/\/+$/, "") || "/";
  if (APP_DIST_DIR && existsSync(APP_DIST_DIR)) {
    if (clean === "/kiosk") {
      return serveFromDir(STATIC_DIR, "index.html", acceptsGzip, response);
    }
    if (clean === "/kiosk/link.html" || clean === "/link.html") {
      return serveFromDir(STATIC_DIR, "link.html", acceptsGzip, response);
    }
    if (APP_SPA_ROUTES.has(clean)) {
      return serveFromDir(APP_DIST_DIR, "index.html", acceptsGzip, response, { "referrer-policy": "no-referrer" });
    }
    if (serveFromDir(APP_DIST_DIR, pathname, acceptsGzip, response, { "referrer-policy": "no-referrer" })) {
      return true;
    }
  }
  return serveFromDir(STATIC_DIR, pathname === "/" ? "index.html" : pathname, acceptsGzip, response);
}
/** 연결 페이지가 이 서버를 찾을 주소. 페이지 기본값(localhost:8787)과 다를 때만 QR에 넣는다. */
const KIOSK_PUBLIC_URL = process.env.KIOSK_PUBLIC_URL;
/** phantom 또는 solflare 로 두면 QR이 그 지갑 앱을 바로 연다. 비우면 연결 페이지에서 지갑을 고른다. */
const LINK_QR_WALLET = process.env.LINK_QR_WALLET as WalletApp | undefined;
const RAW_CLAIM_BASE = process.env.CLAIM_BASE_URL?.trim() ?? "";
const AUTO_CLAIM_BASE = RAW_CLAIM_BASE === "auto" || (!RAW_CLAIM_BASE && Boolean(APP_DIST_DIR));
const STATIC_CLAIM_BASE = !AUTO_CLAIM_BASE && RAW_CLAIM_BASE ? new URL(RAW_CLAIM_BASE) : null;
function claimBaseUrl(): URL | null {
  if (STATIC_CLAIM_BASE) return STATIC_CLAIM_BASE;
  if (!AUTO_CLAIM_BASE) return null;
  const pub = publicUrl();
  if (pub) return new URL(`${pub}/claim`);
  if (!ON_DEVNET) return new URL(`http://localhost:${PORT}/claim`);
  return null;
}
/** 지갑 없이 투입한 사람이 수령 QR을 찍을 수 있는 시간(초). */
const CLAIM_TTL_SECS = 300;
const MAX_ITEMS = 24;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function main() {
  if ((ON_DEVNET || PUBLIC_URL || !["127.0.0.1", "::1", "localhost"].includes(HOST)) &&
      (TOKEN.length < 16 || DEVICE_TOKEN.length < 16 || TOKEN === DEVICE_TOKEN)) {
    throw new Error("Devnet 및 네트워크 시연에는 서로 다른 16자 이상의 KIOSK_TOKEN과 DEVICE_TOKEN이 필요합니다");
  }
  const initialClaimBase = claimBaseUrl();
  if (initialClaimBase && (initialClaimBase.username || initialClaimBase.password || initialClaimBase.hash ||
      (initialClaimBase.protocol !== "https:" && (ON_DEVNET || initialClaimBase.protocol !== "http:" ||
        !["localhost", "127.0.0.1"].includes(initialClaimBase.hostname))))) {
    throw new Error("CLAIM_BASE_URL은 HTTPS 앱 주소여야 합니다");
  }
  const chain = ON_DEVNET ? await loadDevnetKioskCampaign() : await setupLocalCampaign({ budget: 10_000, deviceLimit: 5_000 });
  const { campaign, deviceKey, device, server, reader } = chain;
  const log = (text: string) => console.log(`[${new Date().toLocaleTimeString("ko-KR")}] ${text}`);
  const short = (key: PublicKey | string) => `${key.toString().slice(0, 4)}…${key.toString().slice(-4)}`;

  // ------------------------------------------------------------------ 방문객 세션
  const statePath = process.env.KIOSK_STATE_FILE || (ON_DEVNET ? join(__dirname, "..", ".kiosk-state.json") : undefined);
  const journal = new ReturnJournal(statePath, `${chain.programId}/${campaign}/${deviceKey}`);
  const active = () => journal.active!;
  const expired = (visit: Visit) => Date.now() / 1000 > visit.expiresAt;
  const linkSession = (visit: Visit): LinkSession => ({
    sessionId: visit.id, expiresAt: visit.expiresAt, campaign, deviceKey,
  });
  let settling = false;
  let recognitionInProgress = false;
  const simVisitor = Keypair.generate();
  const clients = new Set<ServerResponse>();

  const emit = (event: Record<string, unknown>) => {
    const frame = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of clients) client.write(frame);
  };
  /** 휴대폰에서 열리는 연결 페이지 주소 (세션 정보 포함). */
  const linkPageUrl = (visit: Visit) => {
    const claimBase = claimBaseUrl();
    if (claimBase && visit.items.length === 1) {
      const url = new URL(claimBase);
      url.searchParams.set("t", visit.token);
      return url.href;
    }
    return encodeLinkQr(linkSession(visit), KIOSK_PUBLIC_URL
      ? `${linkPageBase()}?kiosk=${encodeURIComponent(KIOSK_PUBLIC_URL)}` : linkPageBase());
  };
  const sessionEvent = (visit = active()) => ({
    type: "session",
    sessionId: visit.id,
    qr: LINK_QR_WALLET ? walletBrowseUrl(LINK_QR_WALLET, linkPageUrl(visit)) : linkPageUrl(visit),
    link: linkPageUrl(visit),
    expiresAt: visit.expiresAt,
  });

  function openSession() {
    const fresh = createLinkSession(campaign, deviceKey, LINK_TTL_SECS);
    journal.open(fresh.sessionId, fresh.expiresAt);
    emit(sessionEvent());
    log(`새 세션 ${fresh.sessionId.slice(0, 8)} (QR 표시)`);
  }
  if (!journal.active) openSession();
  const hasCommand = () => journal.state.commands.some((command) =>
    command.result === undefined || (command.result === "interrupted" && !command.resolution));
  const canAccept = () => !hasCommand() && active().items.length === 0 && !recognitionInProgress;

  // 공개 주소가 바뀌면 QR을 새 주소로 다시 내보낸다 (같은 세션, 주소만 교체).
  let lastLinkBase = `${linkPageBase()}|${claimBaseUrl()?.href ?? ""}`;
  setInterval(() => {
    const base = `${linkPageBase()}|${claimBaseUrl()?.href ?? ""}`;
    if (base === lastLinkBase) return;
    lastLinkBase = base;
    log(`공개 주소 변경 → QR 갱신: ${claimBaseUrl()?.href ?? linkPageBase()}`);
    emit(sessionEvent());
  }, 3000);

  setInterval(() => {
    const visit = active();
    if (hasCommand() || recognitionInProgress) return;
    const paid = visit.items.length > 0 && visit.items.every((item) => item.paid);
    if (!paid && !expired(visit)) return;
    if (visit.recipient && visit.items.some((item) => !item.paid)) return;
    try { openSession(); } catch (error) { log(String(error)); }
  }, 1000);

  function announce(visit: Visit) {
    emit(sessionEvent(visit));
    if (visit.recipient) emit({ type: "linked", wallet: visit.recipient });
    emit({
      type: "recognized",
      itemTypes: visit.items.map((item) => item.itemType),
      returnIds: visit.items.map((item) => item.returnId),
    });
  }

  function link(visit: Visit, request: LinkRequest) {
    if (!request || typeof request.sessionId !== "string" || typeof request.wallet !== "string" ||
        typeof request.signature !== "string") throw new HttpError(400, "지갑 서명 요청이 올바르지 않습니다");
    if (claimBaseUrl() && !visit.items.length) throw new HttpError(409, "먼저 용기를 반납해 주세요");
    const verified = verifyLinkRequest(linkSession(visit), request).toBase58();
    if (visit.recipient && visit.recipient !== verified) throw new HttpError(409, "이미 다른 지갑이 연결된 세션입니다");
    if (!visit.recipient) journal.editVisit(visit.id, (stored) => { stored.recipient = verified; });
    if (visit.id === active().id) emit({ type: "linked", wallet: verified });
    void settlePending();
  }

  const admissionQuote = new AdmissionQuote(async () => {
    const [view, deviceAccount] = await Promise.all([
      rv.fetchCampaignView(reader, campaign), reader.account.device.fetch(device),
    ]);
    return {
      view, limit: BigInt(deviceAccount.payoutLimit.sub(deviceAccount.totalPaid).toString()),
      deviceActive: deviceAccount.active,
    };
  });

  function quoteItems(itemTypes: number[], evidenceHash?: Uint8Array): ReturnRecord[] {
    const pricing = admissionQuote.current;
    if (!pricing) throw new HttpError(503, "보상 가능 금액을 확인할 수 없습니다");
    if (pricing.view.status !== "active" || !pricing.deviceActive) throw new HttpError(409, "반납 접수가 중지되었습니다");
    let quote: rv.Quote;
    try { quote = rv.quoteReturns(pricing.view.rates, itemTypes); }
    catch { throw new HttpError(409, "해당 품목은 보상 접수 대상이 아닙니다"); }
    const reserved = journal.state.visits.flatMap((visit) => visit.items)
      .filter((item) => !item.paid)
      .reduce((sum, item) => sum + BigInt(item.amount), 0n);
    if (pricing.view.vaultBalance - reserved < quote.total || pricing.limit - reserved < quote.total) {
      throw new HttpError(409, "반납 보상 예산 또는 기기 한도가 부족합니다");
    }
    return itemTypes.map((itemType) => ({
      returnId: randomUUID(), itemType, amount: pricing.view.rates[itemType].toString(),
      evidenceHash: evidenceHash ? Buffer.from(evidenceHash).toString("hex") : undefined,
    }));
  }

  function recognize(itemTypes: number[], delayMs: number) {
    const claimMode = Boolean(claimBaseUrl());
    if (!canAccept()) throw new HttpError(409, "이전 방문객의 반납을 처리하고 있습니다");
    if (!Array.isArray(itemTypes) || itemTypes.length === 0 || itemTypes.length > (claimMode ? 1 : MAX_ITEMS) ||
        itemTypes.some((itemType) => !Number.isInteger(itemType) || itemType < 0 ||
          itemType >= (claimMode ? 2 : rv.MAX_ITEM_TYPES))) {
      throw new HttpError(400, "보상 품목 개수 또는 형식이 맞지 않습니다");
    }
    if (expired(active())) openSession();
    const items = quoteItems(itemTypes);
    const visit = active();
    journal.editVisit(visit.id, (stored) => {
      stored.items = items;
      if (delayMs > 0) stored.settleAfter = Date.now() + delayMs;
      if (!stored.recipient) stored.expiresAt = Math.floor(Date.now() / 1000) + CLAIM_TTL_SECS;
    });
    announce(journal.visit(visit.id));
  }

  async function settlePending() {
    if (settling) return;
    const visit = journal.state.visits.find((entry) =>
      entry.recipient && !entry.review && (entry.settleAfter ?? 0) <= Date.now() && entry.items.some((item) => !item.paid));
    if (!visit) return;
    settling = true;
    try {
      const recipient = new PublicKey(visit.recipient!);
      const pending = visit.items.filter((item) => !item.paid);
      const settled = await rv.fetchSettledMap(reader, campaign, deviceKey, pending.map((item) => item.returnId));
      const observed = pending.filter((item) => settled.get(item.returnId));
      if (observed.some((item) => {
        const receipt = settled.get(item.returnId)!;
        return !receipt.recipient.equals(recipient) || !receipt.campaign.equals(campaign) || !receipt.device.equals(device) ||
          receipt.itemType !== item.itemType || receipt.amount.toString() !== item.amount;
      })) {
        journal.editVisit(visit.id, (stored) => { stored.review = true; });
        return;
      }
      if (observed.length) {
        admissionQuote.invalidate();
        const confirmedIds = new Set(observed.map((item) => item.returnId));
        journal.editVisit(visit.id, (stored) => {
          for (const item of stored.items) {
            if (!confirmedIds.has(item.returnId)) continue;
            item.paid = { signature: stored.attempt?.itemIds.includes(item.returnId) ? stored.attempt.signature : null };
          }
          if (stored.attempt?.itemIds.every((id) => stored.items.find((item) => item.returnId === id)?.paid)) {
            stored.attempt = undefined;
          }
        });
      }
      const current = journal.visit(visit.id);
      if (current.items.every((item) => item.paid)) {
        if (visit.id === active().id && !hasCommand()) openSession();
        return;
      }
      if (current.attempt) {
        if (await chain.connection.getBlockHeight("confirmed") > current.attempt.lastValidBlockHeight) {
          journal.editVisit(current.id, (stored) => { stored.attempt = undefined; });
          return;
        }
        await chain.connection.sendRawTransaction(Buffer.from(current.attempt.raw, "base64"), { maxRetries: 0 });
        return;
      }

      const chunk = current.items.filter((item) => !item.paid).slice(0, rv.SETTLE_CHUNK_SIZE);
      const { instructions, quote } = await rv.buildSettleInstructions(server, {
        campaign, deviceKey, recipient, tokenProgram: TOKEN_PROGRAM_ID,
        items: chunk.map((item) => ({
          returnId: item.returnId, itemType: item.itemType,
          evidenceHash: item.evidenceHash ? Buffer.from(item.evidenceHash, "hex") : undefined,
        })),
      });
      if (chunk.some((item) => quote.lines.find((line) => line.itemType === item.itemType)?.unitAmount.toString() !== item.amount)) {
        journal.editVisit(current.id, (stored) => { stored.review = true; });
        return;
      }
      const lifetime = await chain.connection.getLatestBlockhash("confirmed");
      const tx = new Transaction({ feePayer: chain.settler.publicKey, ...lifetime }).add(...instructions);
      tx.sign(chain.settler);
      const raw = tx.serialize();
      const signature = utils.bytes.bs58.encode(tx.signature!);
      journal.editVisit(current.id, (stored) => {
        stored.attempt = {
          raw: raw.toString("base64"), signature, lastValidBlockHeight: lifetime.lastValidBlockHeight,
          itemIds: chunk.map((item) => item.returnId),
        };
      });
      await chain.connection.sendRawTransaction(raw, { maxRetries: 0 });
    } catch (error) {
      log("정산 재확인 대기: " + (error as Error).message.split("\n")[0]);
    } finally {
      settling = false;
    }
  }

  let decimals: number | undefined;
  async function viewClaim(visit: Visit) {
    if (visit.items.length !== 1) throw new HttpError(404, "수령할 반납 건이 없습니다");
    const item = visit.items[0];
    if (expired(visit) && !visit.recipient) throw new HttpError(410, "수령 QR이 만료되었습니다");
    decimals ??= (await chain.connection.getTokenSupply(chain.mint)).value.decimals;
    return {
      return_id: item.returnId, device_id: process.env.KIOSK_DEVICE_ID ?? "dev-001", item_type: item.itemType === 0 ? "cup" : "bowl",
      payout_state: item.paid ? "CONFIRMED" : visit.review ? "REVIEW_REQUIRED" : visit.attempt ? "SUBMITTED" : "PENDING",
      drop_confirmed: true, recipient_bound: visit.recipient !== null, amount_base_units: item.amount,
      mint: chain.mint.toBase58(), decimals, expires_at: new Date(visit.expiresAt * 1000).toISOString(),
      ...(!visit.recipient ? { link_session: {
        sessionId: visit.id, campaign: campaign.toBase58(), deviceKey: deviceKey.toBase58(), expiresAt: visit.expiresAt,
      } } : {}),
      ...(item.paid ? {
        receipt_address: rv.receiptPda(chain.programId, device, item.returnId).toBase58(),
        tx_signature: item.paid.signature,
      } : {}),
    };
  }

  function claimVisit(t: unknown) {
    if (typeof t !== "string" || !/^[A-Za-z0-9_-]{24}$/.test(t)) throw new HttpError(400, "잘못된 수령 QR입니다");
    const visit = journal.state.visits.find((entry) => entry.token === t && entry.items.length === 1);
    if (!visit) throw new HttpError(404, "수령할 반납 건이 없습니다");
    if (!visit.recipient && expired(visit)) throw new HttpError(410, "수령 QR이 만료되었습니다");
    return visit;
  }

  void admissionQuote.refresh();
  setInterval(() => void admissionQuote.refresh(), 3000);
  setInterval(() => void settlePending(), 3000);

  // ------------------------------------------------------------------ 실물 기기 (제어 보드 + 카메라 보드)
  // 보드가 한 번이라도 붙기 전에는 아무 일도 하지 않는다. 그래서 보드 없이도 조작판으로 시연할 수 있다.
  let hardwareSeen = false;
  let serviceBlock: string | null = null;
  const presence = new PresenceDetector({
    rois: parseRois(process.env.BAY_ROIS),
    threshold: process.env.PRESENCE_THRESHOLD ? Number(process.env.PRESENCE_THRESHOLD) : undefined,
  });
  let lastDiffs: number[] = [];
  const bays = new BayController({
    allocate: (bay, evidence, now) => {
      if (!canAccept()) return null;
      if (expired(active())) openSession();
      try {
        return journal.command(bay, quoteItems([bay], evidence ?? undefined)[0], now);
      } catch (error) {
        if (error instanceof HttpError) return null;
        throw error;
      }
    },
    recorded: (id, bay) => journal.state.commands.some((entry) =>
      entry.id === id && entry.bay === bay && entry.result !== undefined),
    onScanning: (bay) => {
      emit({ type: "scanning" });
      log(`${BAY_LABELS[bay]}: 용기 감지 → 바닥판 열기`);
    },
    onCollected: (bay, _evidence, id) => {
      const visit = journal.complete(id, bay, "dropped", Math.floor(Date.now() / 1000) + CLAIM_TTL_SECS);
      if (!visit) return;
      log(`${BAY_LABELS[bay]}: 낙하 확인 ${visit.items.at(-1)!.returnId}`);
      announce(visit);
      void settlePending();
    },
    onMissed: (bay, result, id) => {
      if (result !== "noResponse") journal.complete(id, bay, result, 0);
      log(`${BAY_LABELS[bay]}: 수거 확인 실패 (${result})`);
      emit({ type: "notice", code: result === "timeout" || result === "noResponse" ? "notDropped" : result });
    },
    onService: (block) => {
      serviceBlock = block;
      if (!hardwareSeen) return;
      emit(block ? { type: "fault", code: block } : { type: "faultCleared" });
      log(block ? `사용 중지: ${block}` : "정상 운영");
    },
  });
  for (const command of journal.state.commands.filter((entry) => entry.result === undefined)) {
    bays.restore(command.id, command.bay, command.issuedAt,
      command.item.evidenceHash ? Buffer.from(command.item.evidenceHash, "hex") : null);
  }
  setInterval(() => hardwareSeen && bays.tick(Date.now()), 500);

  function devicePoll(report: DeviceReport) {
    journal.ensureDurable();
    if (!report || typeof report.lidClosed !== "boolean" || (report.fault !== null && typeof report.fault !== "string") ||
        !Array.isArray(report.bays) || report.bays.length !== 2 ||
        report.bays.some((bay) => typeof bay?.bin !== "boolean" || typeof bay?.floorClosed !== "boolean") ||
        !Array.isArray(report.done) || report.done.length > 4 || report.done.some((result) =>
          !Number.isSafeInteger(result?.id) || result.id < 1 || result.id > 0xffffffff ||
          ![0, 1].includes(result.bay) || !["dropped", "timeout", "jam", "blocked", "interrupted"].includes(result.result))) {
      throw new HttpError(400, "보고 형식이 맞지 않습니다");
    }
    if (!hardwareSeen) {
      hardwareSeen = true;
      log("제어 보드 연결됨");
    }
    return bays.onPoll(report, Date.now());
  }

  function deviceFrame(jpegBytes: Buffer) {
    hardwareSeen = true;
    const readings = presence.feed(jpegBytes);
    lastDiffs = readings.map((r) => Math.round(r.diff * 10) / 10);
    // 감지 순간 사진의 해시를 증빙으로 온체인 지급 기록에 남긴다
    const evidence = readings.some((r) => r.present) ? new Uint8Array(createHash("sha256").update(jpegBytes).digest()) : null;
    bays.onFrame(readings.map((r) => r.present), evidence, Date.now());
    return { present: readings.map((r) => r.present), diff: lastDiffs };
  }

  const readBuffer = (request: IncomingMessage, limit: number) =>
    new Promise<Buffer>((resolve, reject) => {
      const parts: Buffer[] = [];
      let size = 0;
      request.on("data", (part: Buffer) => {
        size += part.length;
        if (size > limit) {
          reject(new HttpError(413, "사진이 너무 큽니다"));
          request.destroy();
        } else parts.push(part);
      });
      request.on("end", () => resolve(Buffer.concat(parts)));
      request.on("error", reject);
    });

  // ------------------------------------------------------------------ HTTP
  const readJson = (request: IncomingMessage) =>
    readBuffer(request, 16_384).then((bytes) => {
      try { return bytes.length ? JSON.parse(bytes.toString("utf8")) : {}; }
      catch { throw new HttpError(400, "JSON 형식이 아닙니다"); }
    });

  const routes: Record<string, (body: any) => unknown> = {
    "POST /link": (body) => link(active(), body),
    "POST /api/returns/claim/lookup": (body) => viewClaim(claimVisit(body?.t)),
    "POST /api/returns/claim": (body) => {
      const visit = claimVisit(body?.t);
      link(visit, body?.link);
      return viewClaim(journal.visit(visit.id));
    },
    // 스크린 없는 보드 테스트용: 운영자 인증으로 1건의 수령 QR을 즉시 발급
    "POST /api/test/issue-claim": async (body) => {
      const rawType = body?.item_type ?? "cup";
      if (rawType !== "cup" && rawType !== "bowl") {
        throw new HttpError(400, "item_type은 cup 또는 bowl이어야 합니다");
      }
      if (!canAccept()) throw new HttpError(409, "이전 방문객의 반납을 처리하고 있습니다");
      recognitionInProgress = true;
      try {
        await admissionQuote.refresh();
        recognitionInProgress = false;
        recognize([rawType === "bowl" ? 1 : 0], 0);
        void settlePending();
      } finally {
        recognitionInProgress = false;
      }
      const visit = active();
      const item = visit.items[0];
      return {
        token: visit.token,
        return_id: item.returnId,
        item_type: rawType,
        ...(claimBaseUrl() ? { claim_url: linkPageUrl(visit) } : {}),
        expires_at: new Date(visit.expiresAt * 1000).toISOString(),
      };
    },
    // 용기가 들어와 카메라가 인식을 시작했을 때 기기가 부른다
    "POST /scanning": () => emit({ type: "scanning" }),
    // 인식 결과. scanMs를 주면 그동안 "인식 중" 화면을 먼저 보여 준다 (시연용)
    "POST /recognize": async (body) => {
      if (!canAccept()) throw new HttpError(409, "이전 방문객의 반납을 처리하고 있습니다");
      recognitionInProgress = true;
      try {
        const scanMs = Math.min(5000, Math.max(0, Number(body.scanMs) || 0));
        if (scanMs > 0) {
          emit({ type: "scanning" });
          await new Promise((resolve) => setTimeout(resolve, scanMs));
        }
        recognitionInProgress = false;
        recognize(body.itemTypes, Math.min(60_000, Math.max(0, Number(body.delayMs) || 0)));
        void settlePending();
      } finally {
        recognitionInProgress = false;
      }
    },
    "POST /reset": () => {
      if (hasCommand() || recognitionInProgress || active().items.some((item) => !item.paid)) {
        throw new HttpError(409, "처리 중인 수거 또는 지급 기록이 있습니다");
      }
      emit({ type: "reset" });
      openSession();
    },
    "POST /recover-claim": (body) => {
      const visit = journal.state.visits.find((entry) => entry.items.some((item) => item.returnId === body?.returnId));
      if (!visit || visit.items.every((item) => item.paid)) throw new HttpError(404, "복구할 미지급 반납이 없습니다");
      if (visit.recipient) {
        journal.editVisit(visit.id, (stored) => { stored.review = false; });
        void settlePending();
        return;
      }
      if (hasCommand() || recognitionInProgress || (active().id !== visit.id && active().items.some((item) => !item.paid))) {
        throw new HttpError(409, "현재 방문객의 반납을 먼저 처리해 주세요");
      }
      journal.update((state) => {
        const stored = state.visits.find((entry) => entry.id === visit.id)!;
        stored.token = randomBytes(18).toString("base64url");
        stored.expiresAt = Math.floor(Date.now() / 1000) + CLAIM_TTL_SECS;
        state.active = stored.id;
      });
      announce(active());
    },
    "POST /resolve-drop": (body) => {
      if (!Number.isSafeInteger(body?.id) || typeof body?.collected !== "boolean") {
        throw new HttpError(400, "기기 명령 ID와 실제 수거 확인 결과가 필요합니다");
      }
      const visit = journal.resolve(body.id, body.collected, Math.floor(Date.now() / 1000) + CLAIM_TTL_SECS);
      if (!visit) throw new HttpError(404, "확인할 중단 기록이 없습니다");
      bays.clearResolved(body.id);
      if (body.collected) { announce(visit); void settlePending(); }
    },
    "POST /sim/scan": async () => {
      // 앱이 하는 일 그대로: QR 문자열을 읽고, 지갑으로 서명해서 보낸다
      const visit = active();
      const signed = await signLinkRequest(linkSession(visit), simVisitor.publicKey, signerFromSecretKey(simVisitor.secretKey));
      if (visit.id !== active().id) throw new HttpError(409, "반납 세션이 바뀌었습니다");
      link(journal.visit(visit.id), signed);
    },
    "POST /sim/intake": async (body) => {
      if (typeof body?.open !== "boolean") throw new HttpError(400, "접수 상태가 맞지 않습니다");
      try { await chain.setIntake(body.open); }
      finally { admissionQuote.invalidate(); }
      log(body.open ? "접수 재개" : "접수 중지");
    },
  };

  createServer(async (request, response) => {
    response.setHeader("access-control-allow-origin", "*");
    response.setHeader("access-control-allow-headers", "content-type, authorization, x-kiosk-token, x-device-token");
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify(body));
    };
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://kiosk");
    } catch {
      json(400, { error: "잘못된 요청 경로입니다" });
      return;
    }
    const key = `${request.method} ${url.pathname}`;
    const authHeader = typeof request.headers.authorization === "string" ? request.headers.authorization.trim() : "";
    const bearerMatch = authHeader.match(/^bearer\s+(\S+)$/i);
    const bearer = bearerMatch?.[1];
    const authorized = !TOKEN || matchesToken(url.searchParams.get("token"), TOKEN) ||
      matchesToken(request.headers["x-kiosk-token"], TOKEN) || matchesToken(bearer, TOKEN);

    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
    } else if (key === "GET /config") {
      json(200, {
        rpcUrl: process.env.PUBLIC_RPC_URL ?? (ON_DEVNET ? "https://api.devnet.solana.com" : chain.rpcUrl),
        campaign: campaign.toBase58(),
        deviceKey: deviceKey.toBase58(),
        unit: "토큰",
      });
    } else if (PROTECTED.has(key) && !authorized) {
      json(401, { error: "토큰이 필요합니다" });
    } else if (key === "POST /device/poll" || key === "POST /device/frame") {
      // 보드 전용 주소. 응답 본문이 곧 보드가 읽는 답이다.
      if (DEVICE_TOKEN && !matchesToken(request.headers["x-device-token"], DEVICE_TOKEN)) {
        json(401, { error: "기기 토큰이 필요합니다" });
        return;
      }
      try {
        if (key === "POST /device/poll") json(200, devicePoll(await readJson(request)));
        else json(200, deviceFrame(await readBuffer(request, MAX_FRAME_BYTES)));
      } catch (e) {
        json(e instanceof HttpError ? e.status : 400, { error: (e as Error).message });
      }
    } else if (key === "GET /device/status") {
      json(200, { hardwareSeen, lastDiffs, rois: presence.rois, ...bays.snapshot(Date.now()),
        unresolved: journal.state.commands.filter((command) => journal.needsReview(command))
          .map(({ id, bay }) => ({ id, bay })),
        unpaid: journal.state.visits.flatMap((visit) => visit.items.filter((item) => !item.paid)
          .map(({ returnId, itemType, amount }) => ({ returnId, itemType, amount, review: Boolean(visit.review), expiresAt: visit.expiresAt }))),
      });
    } else if (key === "GET /events") {
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      clients.add(response);
      request.on("close", () => clients.delete(response));
      // 화면이 새로 붙으면 지금 상태부터 알려 준다
      response.write(`data: ${JSON.stringify(sessionEvent())}\n\n`);
      const visit = active();
      if (visit.recipient) response.write(`data: ${JSON.stringify({ type: "linked", wallet: visit.recipient })}\n\n`);
      if (visit.items.length > 0) response.write(`data: ${JSON.stringify({
        type: "recognized", itemTypes: visit.items.map((item) => item.itemType), returnIds: visit.items.map((item) => item.returnId),
      })}\n\n`);
      if (hardwareSeen && serviceBlock) response.write(`data: ${JSON.stringify({ type: "fault", code: serviceBlock })}\n\n`);
    } else if (routes[key]) {
      try {
        const result = await routes[key](await readJson(request));
        json(200, result ?? { ok: true });
      } catch (e) {
        const linkStatus = e instanceof LinkError
          ? e.code === "expired" ? 410 : e.code === "badWallet" ? 400 : 403
          : 500;
        const status = e instanceof HttpError ? e.status : linkStatus;
        if (status === 500) console.error(e);
        json(status, { error: (e as Error).message, code: e instanceof LinkError ? e.code : undefined });
      }
    } else if (request.method === "GET" && serveStatic(url.pathname, String(request.headers["accept-encoding"] ?? "").includes("gzip"), response)) {
      // 화면(index.html)·연결 페이지(link.html)·방문객 앱(APP_DIST_DIR)과 그 자산
    } else {
      json(404, { error: "없는 경로" });
    }
  }).listen(PORT, HOST, () => {
    log(`시뮬레이터 http://localhost:${PORT}  ${ON_DEVNET ? "Devnet" : "로컬 체인"}  캠페인 ${short(campaign)}  기기 ${short(deviceKey)}`);
    log(`연결 페이지 ${claimBaseUrl()?.href ?? linkPageBase()}`);
    if (APP_DIST_DIR && existsSync(APP_DIST_DIR)) {
      log(`모바일 앱(reusable-app) http://localhost:${PORT}/`);
      if (existsSync(STATIC_DIR)) log(`반납기 화면 http://localhost:${PORT}/kiosk?panel`);
    } else if (existsSync(STATIC_DIR)) {
      log(`반납기 화면 http://localhost:${PORT}/?panel`);
    }
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

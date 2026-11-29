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
import { Keypair, type PublicKey } from "@solana/web3.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { gzipSync } from "node:zlib";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";

import * as rv from "../sdk/return-vault";
import {
  LINK_TTL_SECS,
  LinkError,
  type LinkRequest,
  type LinkSession,
  createLinkSession,
  decodeLinkQr,
  encodeLinkQr,
  signLinkRequest,
  signerFromSecretKey,
  verifyLinkRequest,
  type WalletApp,
  walletBrowseUrl,
} from "../sdk/wallet-link";
import { BAY_LABELS, BayController, type DeviceReport } from "./lib/bays";
import { loadDevnetCampaign } from "./lib/devnet";
import { PresenceDetector, parseRois } from "./lib/presence";
import { setupLocalCampaign } from "./lib/local-campaign";

const PORT = Number(process.env.KIOSK_PORT ?? 8787);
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
const TOKEN = process.env.KIOSK_TOKEN ?? (PUBLIC_URL ? randomBytes(12).toString("hex") : "");
/**
 * 제어 보드와 카메라 보드가 /device/* 를 부를 때 쓰는 토큰. 펌웨어의 config.h 에 같은 값을 넣는다.
 * 조작용 토큰과 따로 둬서, 보드에서 값이 새도 화면·조작 주소는 못 쓰게 한다.
 */
const DEVICE_TOKEN = process.env.DEVICE_TOKEN ?? (process.env.PUBLIC_URL ? randomBytes(12).toString("hex") : "");
/** 카메라 사진 한 장의 최대 크기. */
const MAX_FRAME_BYTES = 400_000;
const PROTECTED = new Set(["GET /device/status", "GET /events", "POST /scanning", "POST /recognize", "POST /reset", "POST /sim/scan", "POST /sim/intake"]);
/** npm run display:build 결과물. 있으면 이 서버가 화면과 연결 페이지를 직접 내준다. */
const STATIC_DIR = join(__dirname, "..", "display", "dist");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
};

/** 압축해 둔 파일. 터널이 느려서 스크립트를 압축하지 않으면 휴대폰에서 한참 걸린다. */
const gzipCache = new Map<string, { mtime: number; body: Buffer }>();

function serveStatic(pathname: string, acceptsGzip: boolean, response: ServerResponse): boolean {
  const file = normalize(join(STATIC_DIR, pathname === "/" ? "index.html" : pathname));
  if (!file.startsWith(STATIC_DIR) || !existsSync(file) || !statSync(file).isFile()) return false;
  const headers: Record<string, string> = {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    // 이름에 해시가 붙은 자산은 바뀌지 않으므로 오래 캐시한다
    "cache-control": pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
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
/** 연결 페이지가 이 서버를 찾을 주소. 페이지 기본값(localhost:8787)과 다를 때만 QR에 넣는다. */
const KIOSK_PUBLIC_URL = process.env.KIOSK_PUBLIC_URL;
/** phantom 또는 solflare 로 두면 QR이 그 지갑 앱을 바로 연다. 비우면 연결 페이지에서 지갑을 고른다. */
const LINK_QR_WALLET = process.env.LINK_QR_WALLET as WalletApp | undefined;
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
  const chain = ON_DEVNET ? await loadDevnetCampaign() : await setupLocalCampaign({ budget: 10_000, deviceLimit: 5_000 });
  const { campaign, deviceKey, device, server, reader } = chain;
  const log = (text: string) => console.log(`[${new Date().toLocaleTimeString("ko-KR")}] ${text}`);
  const short = (key: PublicKey | string) => `${key.toString().slice(0, 4)}…${key.toString().slice(-4)}`;

  // ------------------------------------------------------------------ 방문객 세션
  let session: LinkSession = createLinkSession(campaign, deviceKey, LINK_TTL_SECS);
  let wallet: PublicKey | null = null;
  /** 인식됐지만 아직 지급하지 않은 반납 건. */
  let pending: rv.ReturnItemInput[] = [];
  let settling = false;
  const simVisitor = Keypair.generate();
  const clients = new Set<ServerResponse>();

  const emit = (event: Record<string, unknown>) => {
    const frame = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of clients) client.write(frame);
  };
  /** 휴대폰에서 열리는 연결 페이지 주소 (세션 정보 포함). */
  const linkPageUrl = () =>
    encodeLinkQr(session, KIOSK_PUBLIC_URL ? `${linkPageBase()}?kiosk=${encodeURIComponent(KIOSK_PUBLIC_URL)}` : linkPageBase());
  const sessionEvent = () => ({
    type: "session",
    sessionId: session.sessionId,
    qr: LINK_QR_WALLET ? walletBrowseUrl(LINK_QR_WALLET, linkPageUrl()) : linkPageUrl(),
    link: linkPageUrl(),
    expiresAt: session.expiresAt,
  });

  function openSession() {
    session = createLinkSession(campaign, deviceKey, LINK_TTL_SECS);
    wallet = null;
    emit(sessionEvent());
    log(`새 세션 ${session.sessionId.slice(0, 8)} (QR 표시)`);
  }

  // 공개 주소가 바뀌면 QR을 새 주소로 다시 내보낸다 (같은 세션, 주소만 교체).
  let lastLinkBase = linkPageBase();
  setInterval(() => {
    const base = linkPageBase();
    if (base === lastLinkBase) return;
    lastLinkBase = base;
    log(`공개 주소 변경 → QR 갱신: ${base}`);
    emit(sessionEvent());
  }, 3000);

  // 아무도 없이 만료되면 새 QR로 바꾼다. 수령을 기다리던 건은 미수령으로 남긴다.
  setInterval(() => {
    if (settling || Date.now() / 1000 <= session.expiresAt) return;
    if (pending.length > 0) {
      log(`수령 시간 만료: ${pending.length}건 미지급으로 남김`);
      pending = [];
    }
    openSession();
  }, 1000);

  // ------------------------------------------------------------------ 지갑 연결
  function link(request: LinkRequest) {
    const verified = verifyLinkRequest(session, request); // 서명·세션·만료 검증
    if (wallet && !wallet.equals(verified)) throw new HttpError(409, "이미 다른 지갑이 연결된 세션입니다");
    wallet = verified;
    emit({ type: "linked", wallet: wallet.toBase58() });
    log(`지갑 연결 ${short(wallet)}`);
    void settlePending();
  }

  // ------------------------------------------------------------------ 인식 → 정산
  async function recognize(itemTypes: number[], delayMs: number, evidenceHash?: Uint8Array) {
    if (!Array.isArray(itemTypes) || itemTypes.length === 0 || itemTypes.length > MAX_ITEMS) {
      throw new HttpError(400, `itemTypes는 1~${MAX_ITEMS}개`);
    }
    const view = await rv.fetchCampaignView(reader, campaign);
    let quote: rv.Quote;
    try {
      quote = rv.quoteReturns(view.rates, itemTypes);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }

    // 보상을 줄 수 없으면 투입은 받되 정산하지 않는다. 대기 중인 건의 금액도 예산에서 뺀다.
    const reserved = rv.quoteReturns(view.rates, pending.map((p) => p.itemType)).total;
    const deviceAccount = await reader.account.device.fetch(device);
    const deviceRoom = BigInt(deviceAccount.payoutLimit.sub(deviceAccount.totalPaid).toString()) - reserved;
    const reason =
      view.status !== "active"
        ? "closed"
        : view.vaultBalance - reserved < quote.total
          ? "budget"
          : !deviceAccount.active || deviceRoom < quote.total
            ? "limit"
            : null;
    if (reason) {
      emit({ type: "noReward", count: itemTypes.length, reason });
      log(`인식 ${itemTypes.length}개 → 보상 없음 (${reason})`);
      return;
    }

    const items = itemTypes.map((itemType) => ({ returnId: randomUUID(), itemType, evidenceHash }));
    pending.push(...items);
    emit({ type: "recognized", itemTypes, returnIds: items.map((i) => i.returnId) });
    log(`인식 ${itemTypes.map((t) => rv.ITEM_LABELS[t]).join(", ")} → 합계 ${quote.total}`);

    if (wallet) {
      setTimeout(() => void settlePending(), delayMs);
    } else {
      // 지갑이 없으면 같은 세션을 더 오래 열어 두고 수령 QR로 쓴다
      session = { ...session, expiresAt: Math.floor(Date.now() / 1000) + CLAIM_TTL_SECS };
      emit(sessionEvent());
      log("지갑 미연결 → 수령 QR 표시");
    }
  }

  async function settlePending() {
    if (settling || !wallet || pending.length === 0) return;
    settling = true;
    const recipient = wallet;
    try {
      while (pending.length > 0) {
        const chunk = pending.slice(0, rv.SETTLE_CHUNK_SIZE);
        const { signature, quote } = await rv.settleReturns(server, {
          campaign,
          deviceKey,
          recipient,
          items: chunk,
          tokenProgram: TOKEN_PROGRAM_ID,
        });
        pending = pending.slice(chunk.length);
        log(`정산 ${chunk.length}건 ${quote.total} → ${short(recipient)}  tx ${short(signature)}`);
      }
      // 화면은 체인에서 확정을 직접 보고 "지급 완료"로 바뀐다. 서버는 다음 방문객을 위해 세션만 바꾼다.
      setTimeout(openSession, 1500);
    } catch (e) {
      // 실패한 건은 pending에 남는다. 실제 서버는 fetchSettledMap으로 확인한 뒤 재시도한다.
      log(`정산 실패: ${(e as Error).message.split("\n")[0]}`);
      emit({ type: "noReward", count: pending.length, reason: "error" });
    } finally {
      settling = false;
    }
  }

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
    onScanning: (bay) => {
      emit({ type: "scanning" });
      log(`${BAY_LABELS[bay]}: 용기 감지 → 바닥판 열기`);
    },
    onCollected: (bay, evidence) => {
      presence.rebaseline(bay);
      log(`${BAY_LABELS[bay]}: 낙하 확인 → 수거 완료`);
      // 칸 번호가 곧 품목 번호다. 수거가 확인된 건만 보상 대상이 된다.
      recognize([bay], 0, evidence ?? undefined).catch((e) => log(`인식 처리 실패: ${(e as Error).message}`));
    },
    onMissed: (bay, result) => {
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
  setInterval(() => hardwareSeen && bays.tick(Date.now()), 500);

  function devicePoll(report: DeviceReport) {
    if (!report || typeof report.lidClosed !== "boolean" || !Array.isArray(report.bays)) {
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
    new Promise<any>((resolve, reject) => {
      let body = "";
      request.on("data", (part) => (body += part));
      request.on("end", () => {
        try {
          resolve(body ? JSON.parse(body) : {});
        } catch {
          reject(new HttpError(400, "JSON 형식이 아닙니다"));
        }
      });
      request.on("error", reject);
    });

  const routes: Record<string, (body: any) => unknown> = {
    "POST /link": (body) => link(body),
    // 용기가 들어와 카메라가 인식을 시작했을 때 기기가 부른다
    "POST /scanning": () => emit({ type: "scanning" }),
    // 인식 결과. scanMs를 주면 그동안 "인식 중" 화면을 먼저 보여 준다 (시연용)
    "POST /recognize": async (body) => {
      const scanMs = Number(body.scanMs) || 0;
      if (scanMs > 0) {
        emit({ type: "scanning" });
        await new Promise((resolve) => setTimeout(resolve, scanMs));
      }
      await recognize(body.itemTypes, Number(body.delayMs) || 0);
    },
    "POST /reset": () => {
      pending = [];
      emit({ type: "reset" });
      openSession();
    },
    "POST /sim/scan": async () => {
      // 앱이 하는 일 그대로: QR 문자열을 읽고, 지갑으로 서명해서 보낸다
      const scanned = decodeLinkQr(linkPageUrl());
      link(await signLinkRequest(scanned, simVisitor.publicKey, signerFromSecretKey(simVisitor.secretKey)));
    },
    "POST /sim/intake": async (body) => {
      await chain.setIntake(Boolean(body.open));
      log(body.open ? "접수 재개" : "접수 중지");
    },
  };

  createServer(async (request, response) => {
    response.setHeader("access-control-allow-origin", "*");
    response.setHeader("access-control-allow-headers", "content-type, x-kiosk-token, x-device-token");
    const url = new URL(request.url ?? "/", "http://kiosk");
    const key = `${request.method} ${url.pathname}`;
    const authorized = !TOKEN || url.searchParams.get("token") === TOKEN || request.headers["x-kiosk-token"] === TOKEN;
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify(body));
    };

    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
    } else if (key === "GET /config") {
      json(200, {
        rpcUrl: process.env.PUBLIC_RPC_URL ?? chain.rpcUrl,
        campaign: campaign.toBase58(),
        deviceKey: deviceKey.toBase58(),
        unit: "토큰",
      });
    } else if (PROTECTED.has(key) && !authorized) {
      json(401, { error: "토큰이 필요합니다" });
    } else if (key === "POST /device/poll" || key === "POST /device/frame") {
      // 보드 전용 주소. 응답 본문이 곧 보드가 읽는 답이다.
      if (DEVICE_TOKEN && request.headers["x-device-token"] !== DEVICE_TOKEN) {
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
      json(200, { hardwareSeen, lastDiffs, rois: presence.rois, ...bays.snapshot(Date.now()) });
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
      if (wallet) response.write(`data: ${JSON.stringify({ type: "linked", wallet: wallet.toBase58() })}\n\n`);
      if (hardwareSeen && serviceBlock) response.write(`data: ${JSON.stringify({ type: "fault", code: serviceBlock })}\n\n`);
    } else if (routes[key]) {
      try {
        await routes[key](await readJson(request));
        json(200, { ok: true });
      } catch (e) {
        const status = e instanceof HttpError ? e.status : e instanceof LinkError ? 400 : 500;
        if (status === 500) console.error(e);
        json(status, { error: (e as Error).message, code: e instanceof LinkError ? e.code : undefined });
      }
    } else if (request.method === "GET" && serveStatic(url.pathname, String(request.headers["accept-encoding"] ?? "").includes("gzip"), response)) {
      // 화면(index.html)·연결 페이지(link.html)와 그 자산
    } else {
      json(404, { error: "없는 경로" });
    }
  }).listen(PORT, "0.0.0.0", () => {
    openSession();
    log(`시뮬레이터 http://localhost:${PORT}  ${ON_DEVNET ? "Devnet" : "로컬 체인"}  캠페인 ${short(campaign)}  기기 ${short(deviceKey)}`);
    log(`연결 페이지 ${linkPageBase()}`);
    if (DEVICE_TOKEN) log(`기기 토큰 (펌웨어 config.h 의 DEVICE_TOKEN): ${DEVICE_TOKEN}`);
    if (existsSync(STATIC_DIR)) log(`반납기 화면 http://localhost:${PORT}/?panel${TOKEN ? `&token=${TOKEN}` : ""}`);
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

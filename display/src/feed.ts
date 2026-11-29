/**
 * 화면에 이벤트를 넣어 주는 쪽.
 *
 * - startKiosk: 기기·승인 서버(또는 scripts/kiosk-sim.ts)에 붙는다. 세션·연결·인식은 서버가 알려 주고,
 *               단가와 지급 확정은 화면이 체인에서 직접 읽는다.
 * - startMock:  서버도 체인도 없이 화면만 돌려 본다 (주소 뒤에 ?mock).
 *
 * 둘 다 시연용 조작판이 쓰는 Driver를 돌려준다.
 */
import { Keypair } from "@solana/web3.js";

import { createLinkSession, encodeLinkQr } from "../../sdk/wallet-link";
import { watchChain } from "./chain";
import type { CampaignInfo, DisplayEvent, DisplayState } from "./machine";

export interface Driver {
  /** 방문객이 QR을 찍고 지갑으로 서명한 것처럼 한다. */
  scan(): Promise<void>;
  /** 카메라 인식과 낙하 확인이 끝난 것처럼 한다. delayMs만큼 정산을 늦출 수 있다. */
  recognize(itemTypes: number[], delayMs?: number): Promise<void>;
  /** 캠페인 접수 중지/재개. */
  setIntake(open: boolean): Promise<void>;
  reset(): Promise<void>;
}

type Dispatch = (event: DisplayEvent) => void;

/** 서버의 조작용 주소를 쓰기 위한 토큰. 화면 주소에 ?token= 으로 준다. */
const token = new URLSearchParams(location.search).get("token") ?? "";

interface KioskConfig {
  rpcUrl: string;
  campaign: string;
  deviceKey: string;
  unit?: string;
}

// ---------------------------------------------------------------------------
// 실제 연결
// ---------------------------------------------------------------------------

export function startKiosk(
  kioskUrl: string,
  getState: () => DisplayState,
  dispatch: Dispatch,
  onConfig: (config: KioskConfig) => void,
): Driver {
  async function connect() {
    let config: KioskConfig;
    try {
      config = await (await fetch(`${kioskUrl}/config`)).json();
    } catch {
      setTimeout(connect, 3000);
      return;
    }
    onConfig(config);
    watchChain(config, getState, dispatch);

    // 서버가 보내는 이벤트: session / linked / recognized / noReward / reset
    const source = new EventSource(`${kioskUrl}/events?token=${token}`);
    source.onopen = () => dispatch({ type: "connection", online: true });
    source.onerror = () => dispatch({ type: "connection", online: false });
    source.onmessage = (message) => {
      try {
        dispatch({ ...JSON.parse(message.data), now: Date.now() });
      } catch (e) {
        console.warn("알 수 없는 이벤트", message.data, e);
      }
    };
  }
  void connect();

  const post = async (path: string, body: unknown = {}) => {
    const response = await fetch(`${kioskUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-kiosk-token": token },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? `오류 ${response.status}`);
  };
  return {
    scan: () => post("/sim/scan"),
    recognize: (itemTypes, delayMs = 0) => post("/recognize", { itemTypes, delayMs, scanMs: 1800 }),
    setIntake: (open) => post("/sim/intake", { open }),
    reset: () => post("/reset"),
  };
}

// ---------------------------------------------------------------------------
// 화면만 돌려 보기
// ---------------------------------------------------------------------------

export function startMock(getState: () => DisplayState, dispatch: Dispatch): Driver {
  const campaignKey = Keypair.generate().publicKey;
  const deviceKey = Keypair.generate().publicKey;
  let campaign: CampaignInfo = {
    status: "active",
    rates: [100n, 150n, 0n, 0n, 0n, 0n, 0n, 0n],
    vaultBalance: 10_000n,
    decimals: 0,
  };
  let session = createLinkSession(campaignKey, deviceKey);

  const openSession = (ttlSecs?: number, keepId = false) => {
    const next = createLinkSession(campaignKey, deviceKey, ttlSecs);
    session = keepId ? { ...next, sessionId: session.sessionId } : next;
    const link = encodeLinkQr(session, `${location.origin}/link.html`);
    dispatch({ type: "session", sessionId: session.sessionId, qr: link, link, expiresAt: session.expiresAt });
  };
  const settleLater = (delayMs: number) => {
    const { screen } = getState();
    if (screen.kind !== "processing") return;
    const pending = screen.pending;
    const amounts = new Map(pending.map((hash, index) => [hash, campaign.rates[screen.itemTypes[index]]]));
    const total = screen.itemTypes.reduce((sum, t) => sum + campaign.rates[t], 0n);
    setTimeout(() => {
      campaign = { ...campaign, vaultBalance: campaign.vaultBalance - total };
      dispatch({
        type: "settled",
        returnIdHashes: pending,
        amounts,
        signature: Keypair.generate().publicKey.toBase58(),
        vaultBalance: campaign.vaultBalance,
        now: Date.now(),
      });
      setTimeout(() => openSession(), 1500);
    }, delayMs);
  };

  dispatch({ type: "connection", online: true });
  dispatch({ type: "campaign", campaign });
  openSession();
  // 대기 중에 만료되면 새 QR
  setInterval(() => {
    const kind = getState().screen.kind;
    if ((kind === "idle" || kind === "linked") && Date.now() / 1000 > session.expiresAt - 1) openSession();
  }, 1000);

  return {
    async scan() {
      const waiting = getState().screen.kind === "claim";
      dispatch({ type: "linked", wallet: Keypair.generate().publicKey.toBase58(), now: Date.now() });
      if (waiting) settleLater(2500);
    },
    async recognize(itemTypes, delayMs = 0) {
      dispatch({ type: "scanning", now: Date.now() });
      await new Promise((resolve) => setTimeout(resolve, 1800));
      if (campaign.status !== "active") {
        dispatch({ type: "noReward", count: itemTypes.length, reason: "closed", now: Date.now() });
        return;
      }
      const returnIds = itemTypes.map(() => crypto.randomUUID());
      dispatch({ type: "recognized", itemTypes, returnIds, now: Date.now() });
      if (getState().wallet) settleLater(2500 + delayMs);
      else openSession(300, true); // 수령 QR은 더 오래 띄운다
    },
    async setIntake(open) {
      campaign = { ...campaign, status: open ? "active" : "intakePaused" };
      dispatch({ type: "campaign", campaign });
    },
    async reset() {
      dispatch({ type: "reset" });
      openSession();
    },
  };
}

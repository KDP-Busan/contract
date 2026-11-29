/**
 * 기기 화면의 상태 전환. 화면에 무엇을 띄울지는 전부 여기서 정한다.
 * DOM도 네트워크도 모르는 순수 함수라서 테스트하기 쉽고, 다른 UI 프레임워크로 옮기기도 쉽다.
 *
 *   대기(QR) ─연결→ 연결됨 ─인식→ 처리 중 ─온체인 확정→ 지급 완료 ─시간 경과→ 대기
 *      └────────인식(지갑 없음)→ 수령 QR ─연결→ 처리 중
 *
 * "지급 완료"로 가는 길은 settled 이벤트 하나뿐이다. settled는 체인에서 확인한 사실로만 만든다
 * (ReturnsSettled 이벤트 또는 Receipt 조회). 서버가 "보냈다"고 한 것만으로는 바뀌지 않는다.
 */
import { type Quote, quoteReturns, returnIdHex } from "../../sdk/return-vault";

/** 처리 중이 이보다 길어지면 지연 안내로 바꾼다. */
export const DELAY_AFTER_MS = 12_000;
/** 지급 완료·보상 없음 화면을 보여주는 시간. */
export const DONE_AFTER_MS = 5_000;
/** 인식 중 화면이 이보다 길어지면(인식 결과가 안 오면) 대기로 돌아간다. */
export const SCAN_TIMEOUT_MS = 20_000;

export interface CampaignInfo {
  status: "active" | "intakePaused" | "closed";
  /** 품목 번호별 1개당 보상액 (토큰 최소 단위). */
  rates: bigint[];
  vaultBalance: bigint;
  /** 토큰 소수 자릿수. */
  decimals: number;
}

export type NoRewardReason = "closed" | "budget" | "limit" | "unclaimed" | "error";

export type Screen =
  | { kind: "idle" }
  | { kind: "linked" }
  /** 용기가 들어와 카메라가 인식하는 중. */
  | { kind: "scanning"; since: number }
  /** 잠깐 띄우는 안내 (예: 용기를 확인하지 못했으니 다시 넣어 달라). */
  | { kind: "notice"; code: string; at: number }
  /** 인식됨, 지갑 연결됨. pending = 아직 온체인 확정을 못 본 반납 건. */
  | { kind: "processing"; itemTypes: number[]; pending: string[]; since: number; delayed: boolean; signature: string | null; known?: string[]; total?: bigint; visitId?: string }
  /** 인식됐는데 지갑이 없음. 수령 QR을 띄우고 연결을 기다린다. */
  | { kind: "claim"; itemTypes: number[]; pending: string[]; known?: string[]; total?: bigint; visitId?: string }
  /** wallet은 지급받은 지갑. 다음 방문객 세션이 열려도 이 화면에서는 그대로 보여 준다. */
  | { kind: "paid"; itemTypes: number[]; wallet: string | null; signature: string | null; at: number; total?: bigint }
  | { kind: "noReward"; count: number; reason: NoRewardReason; at: number };

export interface DisplayState {
  /** 기기·승인 서버와 연결돼 있는가. */
  online: boolean;
  campaign: CampaignInfo | null;
  /** qr = QR에 넣는 문자열, link = 휴대폰에서 열리는 연결 페이지 주소. */
  session: { sessionId: string; qr: string; link?: string; expiresAt: number } | null;
  /** 기기를 쓸 수 없는 사유 (덮개 열림, 수거통 없음, 걸림, 연결 끊김 등). 없으면 null. */
  fault: string | null;
  /** 현재 세션에 연결된 수령 지갑. */
  wallet: string | null;
  screen: Screen;
}

export type DisplayEvent =
  | { type: "connection"; online: boolean }
  /** 체인에서 읽은 캠페인 정보. */
  | { type: "campaign"; campaign: CampaignInfo }
  /** 서버가 연 세션. sessionId가 바뀌면 새 방문객이다. expiresAt은 유닉스 초. */
  | { type: "session"; sessionId: string; qr: string; link?: string; expiresAt: number }
  | { type: "linked"; wallet: string; now: number }
  /** 기기가 사용 불가 상태가 됐다 / 풀렸다. */
  | { type: "fault"; code: string }
  | { type: "faultCleared" }
  /** 잠깐 띄울 안내. */
  | { type: "notice"; code: string; now: number }
  /** 용기가 투입돼 카메라가 인식을 시작했다. */
  | { type: "scanning"; now: number }
  /** 인식과 낙하 확인이 끝난 반납 건. returnIds는 서버가 붙인 ID. */
  | { type: "recognized"; itemTypes: number[]; returnIds: string[]; now: number }
  | { type: "noReward"; count: number; reason: NoRewardReason; now: number }
  /** 체인에서 확인한 지급. returnIdHashes는 returnIdHex 값. */
  | { type: "settled"; returnIdHashes: string[]; signature: string | null; vaultBalance?: bigint;
      amounts?: Map<string, bigint>; recipient?: string; now: number }
  | { type: "tick"; now: number }
  | { type: "reset" };

export const initialState: DisplayState = {
  online: false,
  campaign: null,
  session: null,
  fault: null,
  wallet: null,
  screen: { kind: "idle" },
};

const home = (wallet: string | null): Screen => ({ kind: wallet ? "linked" : "idle" });

export function reduce(state: DisplayState, event: DisplayEvent): DisplayState {
  const { screen } = state;
  switch (event.type) {
    case "connection":
      return state.online === event.online ? state : { ...state, online: event.online };

    case "campaign":
      return { ...state, campaign: event.campaign };

    case "session": {
      const session = { sessionId: event.sessionId, qr: event.qr, link: event.link, expiresAt: event.expiresAt };
      if (state.session?.sessionId === event.sessionId) return { ...state, session };
      // 새 방문객: 지갑 연결을 푼다. 진행 중인 화면은 끝까지 보여준다.
      const resting = screen.kind === "idle" || screen.kind === "linked" || screen.kind === "claim";
      return { ...state, session, wallet: null, screen: resting ? { kind: "idle" } : screen };
    }

    case "linked": {
      const next = { ...state, wallet: event.wallet };
      if (screen.kind === "idle") return { ...next, screen: { kind: "linked" } };
      if (screen.kind === "claim" && screen.visitId === state.session?.sessionId) {
        return {
          ...next,
          screen: {
            kind: "processing",
            itemTypes: screen.itemTypes,
            pending: screen.pending,
            known: screen.known,
            visitId: screen.visitId,
            since: event.now,
            delayed: false,
            signature: null,
            total: screen.total,
          },
        };
      }
      return next;
    }

    case "fault":
      return state.fault === event.code ? state : { ...state, fault: event.code };

    case "faultCleared":
      return state.fault === null ? state : { ...state, fault: null };

    case "notice":
      // 정산이 걸린 화면은 가리지 않는다
      if (screen.kind === "processing" || screen.kind === "paid") return state;
      // 이미 수거된 건이 있으면 그 화면(개수와 QR)을 유지한다
      if (screen.kind === "claim") return state;
      return { ...state, screen: { kind: "notice", code: event.code, at: event.now } };

    case "scanning":
      if (screen.kind !== "idle" && screen.kind !== "linked" && screen.kind !== "notice") return state;
      return { ...state, screen: { kind: "scanning", since: event.now } };

    case "recognized": {
      if (event.returnIds.length === 0 || event.returnIds.length !== event.itemTypes.length) return state;
      const hashes = event.returnIds.map(returnIdHex);
      // 처리 중에 더 넣으면 같은 화면에 합친다
      const visitId = state.session?.sessionId;
      const merging = (screen.kind === "processing" || screen.kind === "claim") && screen.visitId === visitId;
      const previousHashes = merging ? screen.known ?? screen.pending : [];
      const newIndices = hashes.flatMap((hash, index) => previousHashes.includes(hash) ? [] : [index]);
      if (newIndices.length === 0) return state;
      const newItems = newIndices.map((index) => event.itemTypes[index]);
      const newHashes = newIndices.map((index) => hashes[index]);
      const itemTypes = merging ? [...screen.itemTypes, ...newItems] : newItems;
      const pending = merging ? [...screen.pending, ...newHashes] : newHashes;
      const total = merging ? screen.total : undefined;
      const known = [...previousHashes, ...newHashes];
      if (!state.wallet) return { ...state, screen: { kind: "claim", itemTypes, pending, known, total, visitId } };
      return {
        ...state,
        screen: {
          kind: "processing",
          itemTypes,
          pending,
          known,
          visitId,
          since: merging && screen.kind === "processing" ? screen.since : event.now,
          delayed: merging && screen.kind === "processing" ? screen.delayed : false,
          signature: merging && screen.kind === "processing" ? screen.signature : null,
          total,
        },
      };
    }

    case "noReward":
      return { ...state, screen: { kind: "noReward", count: event.count, reason: event.reason, at: event.now } };

    case "settled": {
      const campaign =
        state.campaign && event.vaultBalance !== undefined
          ? { ...state.campaign, vaultBalance: event.vaultBalance }
          : state.campaign;
      if (screen.kind !== "processing" && screen.kind !== "claim") {
        return campaign === state.campaign ? state : { ...state, campaign };
      }
      const done = new Set(event.returnIdHashes);
      const pending = screen.pending.filter((id) => !done.has(id));
      if (pending.length === screen.pending.length) return campaign === state.campaign ? state : { ...state, campaign };
      const signature = event.signature ?? (screen.kind === "processing" ? screen.signature : null);
      const total = event.amounts
        ? screen.pending.reduce((sum, id) => sum + (done.has(id) ? event.amounts!.get(id) ?? 0n : 0n), screen.total ?? 0n)
        : screen.total;
      if (pending.length === 0) {
        return { ...state, campaign, screen: {
          kind: "paid", itemTypes: screen.itemTypes, wallet: event.recipient ?? state.wallet, signature, at: event.now, total,
        } };
      }
      if (screen.kind === "claim") return { ...state, campaign, screen: { ...screen, pending, total } };
      return { ...state, campaign, screen: { ...screen, pending, signature, total } };
    }

    case "tick": {
      const expired = state.session !== null && event.now / 1000 > state.session.expiresAt;
      if (screen.kind === "processing" && !screen.delayed && event.now - screen.since >= DELAY_AFTER_MS) {
        return { ...state, screen: { ...screen, delayed: true } };
      }
      if ((screen.kind === "paid" || screen.kind === "noReward" || screen.kind === "notice") && event.now - screen.at >= DONE_AFTER_MS) {
        return { ...state, screen: home(state.wallet) };
      }
      if (screen.kind === "scanning" && event.now - screen.since >= SCAN_TIMEOUT_MS) {
        return { ...state, screen: home(state.wallet) };
      }
      if (screen.kind === "claim" && (expired || state.session === null)) {
        return {
          ...state,
          session: null,
          screen: { kind: "noReward", count: screen.itemTypes.length, reason: "unclaimed", at: event.now },
        };
      }
      if (expired && (screen.kind === "idle" || screen.kind === "linked")) {
        return { ...state, session: null, wallet: null, screen: { kind: "idle" } };
      }
      return state;
    }

    case "reset":
      return { ...state, wallet: null, screen: { kind: "idle" } };
  }
}

// ---------------------------------------------------------------------------
// 화면에 쓰는 계산
// ---------------------------------------------------------------------------

/**
 * 지금 "사용할 수 없음" 화면을 띄워야 하는가.
 * 이미 수거한 건의 정산·지급 화면은 고장 중에도 끝까지 보여 준다.
 */
export function showsFault(state: DisplayState): boolean {
  const kind = state.screen.kind;
  return state.fault !== null && (kind === "idle" || kind === "linked" || kind === "scanning" || kind === "notice");
}

/** 품목별 개수 × 단가. 캠페인 정보를 아직 못 읽었으면 null. */
export function quoteOf(state: DisplayState, itemTypes: number[]): Quote | null {
  if (!state.campaign) return null;
  try {
    return quoteReturns(state.campaign.rates, itemTypes);
  } catch {
    return null;
  }
}

/** 지금 반납하면 보상을 받을 수 있는가. 못 받으면 사유. */
export function rewardBlock(state: DisplayState): NoRewardReason | null {
  const c = state.campaign;
  if (!c) return null;
  if (c.status !== "active") return "closed";
  const highest = c.rates.reduce((max, r) => (r > max ? r : max), 0n);
  return c.vaultBalance < highest ? "budget" : null;
}

/** 토큰 최소 단위를 사람이 읽는 숫자로. 1234500, 소수 2자리 → "12,345" */
export function formatAmount(amount: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = (amount / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = decimals === 0 ? "" : (amount % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

export const shortAddress = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;

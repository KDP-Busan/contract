/**
 * 상태 → 화면 HTML. 상태가 같으면 같은 문자열이 나온다.
 * 남은 시간처럼 매초 바뀌는 숫자는 data-until 속성만 남기고 main.ts가 채운다.
 */
import qrcode from "qrcode-generator";

import { ITEM_LABELS, type QuoteLine } from "../../sdk/return-vault";
import {
  DONE_AFTER_MS,
  type DisplayState,
  type NoRewardReason,
  formatAmount,
  quoteOf,
  rewardBlock,
  shortAddress,
  showsFault,
} from "./machine";

export interface ViewConfig {
  /** 금액 뒤에 붙는 단위. */
  unit: string;
  /** 시연 모드 표시. */
  mock: boolean;
}

const esc = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const ICONS: Record<number, string> = {
  0: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12l-1.6 16H7.6L6 4z"/><path d="M6.5 9h11"/></svg>',
  1: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 10h18a9 9 0 0 1-18 0z"/><path d="M8.5 20h7"/></svg>',
};
const CHECK =
  '<svg class="check" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="29"/><path d="M19 33.5l9 9 17-19"/></svg>';

/** 대기 화면 그림: 컵과 그릇이 투입구로 들어간다. */
const CONTAINERS = `<svg viewBox="0 0 440 400" aria-hidden="true">
  <defs>
    <linearGradient id="kiosk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#118a65"/><stop offset="1" stop-color="#0a6b4e"/></linearGradient>
    <linearGradient id="cupBody" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e7e1d2"/></linearGradient>
    <linearGradient id="bowlBody" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d9efe3"/><stop offset="1" stop-color="#a9d3be"/></linearGradient>
    <linearGradient id="coin" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffd27a"/><stop offset="1" stop-color="#e79a1f"/></linearGradient>
  </defs>
  <!-- 배경 -->
  <path d="M60 210c0-96 78-170 172-170s168 60 168 160-70 172-172 172S60 306 60 210z" fill="#e4ecdc"/>
  <circle cx="92" cy="92" r="7" fill="#c9dcc8"/><circle cx="388" cy="318" r="10" fill="#c9dcc8"/>
  <ellipse cx="220" cy="372" rx="132" ry="12" fill="#14201b" opacity=".12"/>
  <!-- 반납기 -->
  <rect x="112" y="186" width="216" height="180" rx="24" fill="url(#kiosk)"/>
  <path d="M112 330h216v12a24 24 0 0 1-24 24H136a24 24 0 0 1-24-24z" fill="#075a41"/>
  <rect x="146" y="204" width="148" height="30" rx="15" fill="#053b2b"/>
  <rect x="154" y="210" width="132" height="10" rx="5" fill="#021f16"/>
  <rect x="146" y="252" width="148" height="62" rx="12" fill="#f3f0e8"/>
  <circle cx="176" cy="283" r="15" fill="#0a6b4e"/><path d="M169 283l5 5 9-10" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="202" y="272" width="76" height="8" rx="4" fill="#14201b"/><rect x="202" y="288" width="48" height="7" rx="3.5" fill="#b9c2b8"/>
  <circle cx="300" cy="346" r="5" fill="#7fd0ad"/>
  <!-- 컵 -->
  <g class="float a" transform="rotate(-9 236 120)">
    <path d="M204 76h64l-9 112a8 8 0 0 1-8 7h-30a8 8 0 0 1-8-7z" fill="url(#cupBody)"/>
    <path d="M208 122h56l-4 44h-48z" fill="#0a6b4e"/>
    <path d="M229 137c4-7 12-7 14 0 1 6-5 11-7 13-3-2-9-7-7-13z" fill="#bfe5d2"/>
    <rect x="197" y="62" width="78" height="16" rx="8" fill="#14201b"/>
    <rect x="222" y="52" width="28" height="12" rx="6" fill="#14201b"/>
    <path d="M214 84l5 100" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".7"/>
  </g>
  <!-- 그릇 -->
  <g class="float b" transform="translate(-26 34) rotate(-6 118 160)">
    <path d="M64 142h108c0 32-24 54-54 54s-54-22-54-54z" fill="url(#bowlBody)"/>
    <rect x="58" y="132" width="120" height="14" rx="7" fill="#0a6b4e"/>
    <rect x="100" y="194" width="36" height="8" rx="4" fill="#8fc3aa"/>
    <path d="M78 156c4 14 14 24 26 29" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".8"/>
  </g>
  <!-- 움직임 선 -->
  <g stroke="#14201b" stroke-width="4" stroke-linecap="round" opacity=".35"><path d="M196 22v16"/><path d="M236 12v20"/><path d="M276 26v14"/><path d="M70 118v14"/><path d="M112 110v14"/></g>
  <!-- 보상 -->
  <g class="float c"><circle cx="360" cy="150" r="27" fill="url(#coin)"/><circle cx="360" cy="150" r="19" fill="none" stroke="#fff3d6" stroke-width="3"/><path d="M360 140v20m-10-10h20" stroke="#fff" stroke-width="4.5" stroke-linecap="round"/></g>
  <g class="float d"><circle cx="394" cy="214" r="15" fill="url(#coin)"/><circle cx="394" cy="214" r="9.5" fill="none" stroke="#fff3d6" stroke-width="2.5"/></g>
  <path d="M330 86l4 10 10 4-10 4-4 10-4-10-10-4 10-4z" fill="#e79a1f"/>
  <path d="M52 250l3 7 7 3-7 3-3 7-3-7-7-3 7-3z" fill="#0a6b4e"/>
</svg>`;

const REASONS: Record<NoRewardReason, { title: string; detail: string }> = {
  closed: { title: "보상 접수가 마감되었습니다", detail: "용기는 정상적으로 반납되었습니다." },
  budget: { title: "보상 예산이 모두 소진되었습니다", detail: "용기는 정상적으로 반납되었습니다." },
  limit: { title: "이 기기의 보상 한도에 도달했습니다", detail: "용기는 정상적으로 반납되었습니다." },
  unclaimed: { title: "보상 수령 시간이 지났습니다", detail: "용기는 정상적으로 반납되었습니다." },
  error: { title: "보상을 처리하지 못했습니다", detail: "반납은 기록되었습니다. 운영자에게 문의해 주세요." },
};

/** 기기를 쓸 수 없을 때의 안내. 방문객이 할 수 있는 일이 있으면 같이 적는다. */
const FAULTS: Record<string, { title: string; detail: string }> = {
  lidOpen: { title: "덮개가 열려 있습니다", detail: "덮개를 닫으면 다시 사용할 수 있습니다." },
  binMissing: { title: "수거통이 빠져 있습니다", detail: "운영자가 수거통을 넣으면 다시 사용할 수 있습니다." },
  floorOpen: { title: "바닥판이 열려 있습니다", detail: "운영자에게 알려 주세요." },
  jam: { title: "용기가 걸렸습니다", detail: "손을 넣지 말고 운영자에게 알려 주세요." },
  deviceOffline: { title: "기기 연결이 끊겼습니다", detail: "잠시 뒤 다시 시도해 주세요." },
  cameraOffline: { title: "카메라 연결이 끊겼습니다", detail: "잠시 뒤 다시 시도해 주세요." },
  fault: { title: "점검이 필요합니다", detail: "운영자에게 알려 주세요." },
};
const NOTICES: Record<string, { title: string; detail: string }> = {
  notDropped: { title: "용기를 확인하지<br />못했습니다", detail: "용기를 꺼내 다시 넣어 주세요. 이번 건은 보상에 포함되지 않았습니다." },
  jam: { title: "용기가 걸렸습니다", detail: "손을 넣지 말고 운영자에게 알려 주세요." },
  blocked: { title: "지금은 받을 수<br />없습니다", detail: "덮개와 수거통을 확인한 뒤 다시 넣어 주세요." },
};

const qrCache = new Map<string, string>();
function qrSvg(text: string): string {
  const cached = qrCache.get(text);
  if (cached) return cached;
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let path = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) path += `M${c} ${r}h1v1h-1z`;
  }
  const svg = `<svg class="qr" viewBox="-2 -2 ${n + 4} ${n + 4}" shape-rendering="crispEdges" role="img" aria-label="지갑 연결 QR"><path d="${path}"/></svg>`;
  if (qrCache.size > 8) qrCache.clear();
  qrCache.set(text, svg);
  return svg;
}

export function render(state: DisplayState, cfg: ViewConfig): string {
  const { screen, campaign } = state;
  const decimals = campaign?.decimals ?? 0;
  const money = (amount: bigint) => formatAmount(amount, decimals);
  const unit = esc(cfg.unit);

  const rows = (itemTypes: number[], lines: QuoteLine[] | null) => {
    // 단가를 아직 못 읽었으면 개수만 보여준다
    const list =
      lines ??
      [...new Set(itemTypes)].sort().map((t) => ({
        itemType: t,
        label: ITEM_LABELS[t] ?? `품목 ${t}`,
        count: itemTypes.filter((x) => x === t).length,
        unitAmount: null,
        subtotal: null,
      }));
    return `<ul class="rows">${list
      .map(
        (l) => `<li>
          <span class="icon">${ICONS[l.itemType] ?? ICONS[0]}</span>
          <span class="name">${esc(l.label)}</span>
          <span class="count">${l.count}개</span>
          <span class="calc">${l.unitAmount === null ? "" : `× ${money(l.unitAmount)}`}</span>
          <span class="sub">${l.subtotal === null ? "" : money(l.subtotal)}</span>
        </li>`,
      )
      .join("")}</ul>`;
  };

  const total = (label: string, amount: bigint | null, sign = "") =>
    `<div class="total">
      <span class="total-label">${label}</span>
      <span class="num">${amount === null ? "…" : sign + money(amount)}</span>
      <span class="unit">${unit}</span>
    </div>`;

  const rateCard = () => {
    if (!campaign) return "";
    const items = campaign.rates
      .map((rate, t) => ({ rate, t }))
      .filter(({ rate }) => rate > 0n)
      .map(
        ({ rate, t }) =>
          `<span class="rate"><span class="icon">${ICONS[t] ?? ICONS[0]}</span>${esc(ITEM_LABELS[t] ?? `품목 ${t}`)} <b>${money(rate)}</b></span>`,
      )
      .join("");
    return `<div class="rates"><span class="rates-label">1개당 보상 (${unit})</span>${items}</div>`;
  };

  const qrCard = (caption: string) => {
    if (!state.session) return `<aside class="qr-card empty"><p>QR 준비 중…</p></aside>`;
    return `<aside class="qr-card">
      ${qrSvg(state.session.qr)}
      <p class="qr-caption">${caption}</p>
      <p class="qr-time"><span data-until="${state.session.expiresAt}"></span> 남음</p>
    </aside>`;
  };

  const shownWallet = screen.kind === "paid" ? screen.wallet : state.wallet;
  const walletChip = (label: string) =>
    shownWallet ? `<span class="chip"><i>${label}</i>${esc(shortAddress(shownWallet))}</span>` : "";

  const block = rewardBlock(state);
  let tone = "paper";
  let main = "";
  let bar = "";

  const faultInfo = showsFault(state) ? (FAULTS[state.fault!] ?? FAULTS.fault) : null;
  if (faultInfo) {
    tone = "muted";
    main = `<section class="center">
      <p class="status wait">사용 중지</p>
      <h1>잠시 사용할 수<br />없습니다</h1>
      <p class="lead">${faultInfo.title}<br />${faultInfo.detail}</p>
    </section>`;
  } else switch (screen.kind) {
    case "notice": {
      const notice = NOTICES[screen.code] ?? NOTICES.notDropped;
      tone = "amber";
      main = `<section class="center">
        <p class="status wait">다시 넣어 주세요</p>
        <h1>${notice.title}</h1>
        <p class="lead">${notice.detail}</p>
      </section>`;
      bar = `<div class="countbar" style="animation-duration:${DONE_AFTER_MS}ms"></div>`;
      break;
    }

    case "idle":
      if (block) {
        tone = "muted";
        main = `<section class="center">
          <p class="eyebrow">안내</p>
          <h1>지금은 보상 없이<br />반납만 가능합니다</h1>
          <p class="lead">${REASONS[block].title}</p>
        </section>`;
      } else {
        main = `<section class="split">
          <div class="copy">
            <h1>용기를 투입구에<br />넣어 주세요</h1>
            <ol class="steps"><li>용기 투입</li><li>카메라로 QR 스캔</li><li>보상 지급</li></ol>
            ${rateCard()}
          </div>
          <aside class="art">${CONTAINERS}</aside>
        </section>`;
      }
      break;

    case "linked":
      main = `<section class="center">
        <p class="status ok">${CHECK}지갑 연결됨 · ${state.wallet ? esc(shortAddress(state.wallet)) : ""}</p>
        <h1>용기를 투입구에<br />넣어 주세요</h1>
        ${block ? `<p class="lead warn">${REASONS[block].title} — 보상 없이 반납됩니다</p>` : rateCard()}
        ${state.session ? `<p class="hint"><span data-until="${state.session.expiresAt}"></span> 안에 투입해 주세요</p>` : ""}
      </section>`;
      break;

    case "scanning":
      main = `<section class="center">
        <p class="status work"><span class="spinner"></span>인식 중</p>
        <h1>카메라가 용기를<br />확인하고 있습니다</h1>
        <p class="lead">잠시만 기다려 주세요. 개수와 보상 금액이 곧 표시됩니다.</p>
      </section>`;
      break;

    case "processing": {
      const quote = quoteOf(state, screen.itemTypes);
      const count = screen.itemTypes.length;
      const confirmed = count - screen.pending.length;
      tone = screen.delayed ? "amber" : "paper";
      main = `<section class="pair">
        <div class="receipt">
          <p class="eyebrow">반납 완료 ${count}개</p>
          ${rows(screen.itemTypes, quote?.lines ?? null)}
        </div>
        <div class="receipt">
          ${total("받을 보상", quote?.total ?? null)}
          ${
            screen.delayed
              ? `<p class="status wait"><span class="spinner"></span>지급이 늦어지고 있습니다</p>
                 <p class="lead">반납은 기록되었습니다. 보상은 자동으로 지급되니 기다리지 않으셔도 됩니다. 지갑에서 확인할 수 있습니다.</p>`
              : `<p class="status work"><span class="spinner"></span>보상 처리 중</p>
                 <p class="lead">${confirmed > 0 ? `${count}건 중 ${confirmed}건 지급 확인` : "블록체인에서 지급을 확인하고 있습니다"}</p>`
          }
        </div>
      </section>`;
      break;
    }

    case "claim": {
      const quote = quoteOf(state, screen.itemTypes);
      main = `<section class="split">
        <div class="receipt">
          <p class="status ok">${CHECK}인식 완료 · 확인된 용기 ${screen.itemTypes.length}개</p>
          ${rows(screen.itemTypes, quote?.lines ?? null)}
          ${total("받을 보상", quote?.total ?? null)}
        </div>
        ${qrCard("휴대폰 카메라로 QR을 찍어<br />보상 받을 지갑을 연결하세요")}
      </section>`;
      break;
    }

    case "paid": {
      const quote = quoteOf(state, screen.itemTypes);
      tone = "paid";
      main = `<section class="pair">
        <div class="receipt">
          <p class="status done">${CHECK}지급 완료</p>
          ${total("받은 보상", quote?.total ?? null, "+")}
        </div>
        <div class="receipt">
          ${rows(screen.itemTypes, quote?.lines ?? null)}
          <p class="lead">감사합니다. 보상은 연결한 지갑에서 확인할 수 있습니다.</p>
        </div>
      </section>`;
      bar = `<div class="countbar" style="animation-duration:${DONE_AFTER_MS}ms"></div>`;
      break;
    }

    case "noReward": {
      const reason = REASONS[screen.reason];
      tone = "muted";
      main = `<section class="center">
        <p class="eyebrow">반납 완료 ${screen.count}개</p>
        <h1>이번 반납은 보상이<br />지급되지 않습니다</h1>
        <p class="lead">${reason.title}<br />${reason.detail}</p>
      </section>`;
      bar = `<div class="countbar" style="animation-duration:${DONE_AFTER_MS}ms"></div>`;
      break;
    }
  }

  const health = !state.online
    ? { cls: "off", text: "서버 연결 중…" }
    : state.fault
      ? { cls: "warn", text: "사용 중지" }
    : !campaign
      ? { cls: "off", text: "체인 정보 읽는 중…" }
      : block
        ? { cls: "warn", text: "보상 중단" }
        : { cls: "on", text: "보상 진행 중" };

  const txChip =
    screen.kind === "paid" && screen.signature
      ? `<span class="chip"><i>거래</i>${esc(shortAddress(screen.signature))}</span>`
      : "";
  const showWallet = screen.kind === "processing" || screen.kind === "paid";

  return `<div class="frame tone-${tone}" data-screen="${faultInfo ? "fault" : screen.kind}">
    ${tone === "paid" ? '<div class="wash"></div>' : ""}
    <header>
      <span class="brand">다회용기 반납기${cfg.mock ? ' <em class="mock">시연 모드</em>' : ""}</span>
      <span class="health ${health.cls}"><i></i>${health.text}</span>
    </header>
    <main>${main}</main>
    <footer>
      <span class="chips">${showWallet ? walletChip("받는 지갑") : ""}${txChip}</span>
      ${campaign ? `<span class="budget">남은 보상 예산 <b>${money(campaign.vaultBalance)}</b> ${unit}</span>` : ""}
    </footer>
    ${bar}
  </div>`;
}

/** data-until(유닉스 초)이 붙은 요소에 남은 시간을 m:ss로 채운다. */
export function updateCountdowns(root: ParentNode, nowMs: number) {
  root.querySelectorAll<HTMLElement>("[data-until]").forEach((el) => {
    const left = Math.max(0, Math.ceil(Number(el.dataset.until) - nowMs / 1000));
    const text = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    if (el.textContent !== text) el.textContent = text;
  });
}

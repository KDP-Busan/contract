/**
 * 방문객 휴대폰에서 열리는 지갑 연결 페이지. 별도 앱 설치 없이 쓴다.
 *
 *   기기 화면의 QR을 휴대폰 기본 카메라로 찍는다 → 이 페이지가 열린다
 *   → 지갑 앱(Phantom·Solflare)의 내장 브라우저로 넘어간다 → 지갑으로 메시지 서명
 *   → 승인 서버 POST /link → 여기서 끝. 이후 처리 중·지급 완료는 반납기 화면에 나온다
 *
 * 서명만 하고 트랜잭션은 보내지 않으므로 방문객은 수수료가 들지 않고 SOL이 없어도 된다.
 * PC 브라우저에 지갑 확장 프로그램이 있으면 그대로 연결된다.
 */
import "./polyfill";
import "./link.css";

import { PublicKey } from "@solana/web3.js";

import { type LinkSession, decodeLinkQr, signLinkRequest, walletBrowseUrl } from "../../sdk/wallet-link";

const params = new URLSearchParams(location.search);
const kioskUrl = (params.get("kiosk") ?? import.meta.env.VITE_KIOSK_URL ?? (location.port === "5173" ? "http://localhost:8787" : location.origin)).replace(/\/$/, "");
const app = document.getElementById("app")!;
const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const esc = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

interface InjectedWallet {
  name: string;
  provider: {
    publicKey?: { toString(): string } | null;
    connect(): Promise<{ publicKey?: { toString(): string } } | boolean | void>;
    signMessage(message: Uint8Array, display?: string): Promise<Uint8Array | { signature: Uint8Array }>;
  };
}

/** 이 브라우저에 들어 있는 지갑. 지갑 앱의 내장 브라우저나 PC 확장 프로그램이면 잡힌다. */
function detectWallet(): InjectedWallet | null {
  const w = window as any;
  if (w.phantom?.solana?.isPhantom) return { name: "Phantom", provider: w.phantom.solana };
  if (w.solflare?.isSolflare) return { name: "Solflare", provider: w.solflare };
  if (typeof w.solana?.signMessage === "function") return { name: w.solana.isPhantom ? "Phantom" : "지갑", provider: w.solana };
  return null;
}

type View =
  | { kind: "invalid"; message: string }
  | { kind: "open" } // 지갑이 없는 브라우저: 지갑 앱에서 열기
  | { kind: "ready"; wallet: InjectedWallet }
  | { kind: "signing"; wallet: InjectedWallet }
  | { kind: "linked"; address: string }
  | { kind: "error"; message: string };

let session: LinkSession | null = null;
let view: View;

try {
  session = decodeLinkQr(location.href);
  view = Date.now() / 1000 > session.expiresAt ? { kind: "invalid", message: "QR이 만료되었습니다. 반납기 화면의 새 QR을 찍어 주세요." } : initialView();
} catch {
  view = { kind: "invalid", message: "반납기 화면의 QR을 다시 찍어 주세요." };
}

function initialView(): View {
  const wallet = detectWallet();
  return wallet ? { kind: "ready", wallet } : { kind: "open" };
}

function render() {
  const body = (() => {
    switch (view.kind) {
      case "invalid":
        return `<h1>연결할 수 없습니다</h1><p class="lead">${esc(view.message)}</p>`;
      case "open":
        return `<h1 class="one">지갑 앱에서 열어 주세요</h1>
          <p class="lead">보상을 받을 Solana 지갑을 고르면 지갑 앱에서 이 페이지가 다시 열립니다.</p>
          <a class="button" href="${walletBrowseUrl("phantom", location.href)}">Phantom에서 열기</a>
          <a class="button ghost" href="${walletBrowseUrl("solflare", location.href)}">Solflare에서 열기</a>
          <p class="note">지갑 앱이 없다면 설치한 뒤 QR을 다시 찍어 주세요.</p>`;
      case "ready":
        return `<h1>보상 받을<br />지갑 연결</h1>
          <p class="lead">${esc(view.wallet.name)} 지갑으로 서명하면 반납기에 연결됩니다.</p>
          <button class="button" data-act="link">지갑 연결하기</button>
          <p class="note">확인용 서명만 합니다. 송금이나 수수료는 없습니다.</p>`;
      case "signing":
        return `<h1>지갑에서<br />서명해 주세요</h1><p class="lead"><span class="spinner"></span>${esc(view.wallet.name)}의 서명 창을 확인하세요.</p>`;
      case "linked":
        // 휴대폰에서는 연결까지만 한다. 인식 결과와 지급은 반납기 화면에 나온다.
        return `<p class="badge">연결 완료 · ${short(view.address)}</p>
          <h1>반납기 화면을<br />확인해 주세요</h1>
          <p class="lead">보상 지급 결과는 반납기 화면에 표시됩니다. 이 창은 닫아도 됩니다.</p>`;
      case "error":
        return `<h1>연결하지 못했습니다</h1><p class="lead">${esc(view.message)}</p>
          <button class="button" data-act="retry">다시 시도</button>`;
    }
  })();
  const tone = view.kind === "linked" ? "ok" : "";
  app.innerHTML = `<main class="${tone}">
    <header>다회용기 반납 보상${session ? `<span>반납기 ${short(session.deviceKey.toBase58())}</span>` : ""}</header>
    <section>${body}</section>
  </main>`;
}

async function link(wallet: InjectedWallet) {
  if (!session) return;
  view = { kind: "signing", wallet };
  render();
  try {
    const connected = await wallet.provider.connect();
    const key = (typeof connected === "object" && connected?.publicKey) || wallet.provider.publicKey;
    if (!key) throw new Error("지갑 주소를 받지 못했습니다");
    const address = new PublicKey(key.toString());

    const request = await signLinkRequest(session, address, async (message) => {
      const signed = await wallet.provider.signMessage(message, "utf8");
      return signed instanceof Uint8Array ? signed : signed.signature;
    });
    const response = await fetch(`${kioskUrl}/link`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error ?? `서버 오류 ${response.status}`);

    view = { kind: "linked", address: address.toBase58() };
    render();
  } catch (e: any) {
    const rejected = e?.code === 4001 || /reject|denied|cancel/i.test(e?.message ?? "");
    view = { kind: "error", message: rejected ? "서명을 취소했습니다." : (e?.message ?? String(e)) };
    render();
  }
}

app.addEventListener("click", (event) => {
  const act = (event.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
  if (act === "link" || act === "retry") {
    const wallet = detectWallet();
    if (wallet) void link(wallet);
    else {
      view = { kind: "open" };
      render();
    }
  }
});

render();
// 지갑이 페이지보다 늦게 주입되는 경우가 있어 잠깐 동안 다시 확인한다
if (view.kind === "open") {
  let tries = 0;
  const timer = setInterval(() => {
    const wallet = detectWallet();
    if (wallet && view.kind === "open") {
      view = { kind: "ready", wallet };
      render();
    }
    if (wallet || ++tries > 20) clearInterval(timer);
  }, 250);
}

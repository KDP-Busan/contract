/**
 * 반납기 화면 진입점.
 *
 *   /                 기기·승인 서버에 연결 (기본 http://localhost:8787, ?kiosk=주소 로 변경)
 *   /?mock            서버·체인 없이 화면만
 *   /?panel           시연용 조작판 표시 (?mock이면 항상 표시)
 *   /?ratio=21:9      화면 비율 (기본 16:9, fill이면 창을 꽉 채움)
 */
import "./polyfill";
import "./style.css";

import { type Driver, startKiosk, startMock } from "./feed";
import { type DisplayEvent, initialState, reduce } from "./machine";
import { mountPanel } from "./panel";
import { type ViewConfig, render, updateCountdowns } from "./view";

const params = new URLSearchParams(location.search);
const mock = params.has("mock");
const kioskUrl = (params.get("kiosk") ?? import.meta.env.VITE_KIOSK_URL ?? (location.port === "5173" ? "http://localhost:8787" : location.origin)).replace(/\/$/, "");

const root = document.getElementById("screen")!;

// 화면 비율. 기본은 가로로 긴 16:9, ?ratio=21:9 처럼 바꾸거나 ?ratio=fill 로 창을 꽉 채운다.
// 반납기 화면은 거치대에 가로로 눕힌 휴대폰이다. 터치 기기에서는 화면을 꽉 채우는 것이 기본이다.
const onPhone = matchMedia("(pointer: coarse)").matches;
const ratio = params.get("ratio") ?? import.meta.env.VITE_SCREEN_RATIO ?? (onPhone ? "fill" : "16:9");
const [ratioW, ratioH] = ratio.split(/[:/x]/).map(Number);
if (ratio === "fill") root.classList.add("fill");
else if (ratioW > 0 && ratioH > 0) document.documentElement.style.setProperty("--ratio", `${ratioW} / ${ratioH}`);
const view: ViewConfig = { unit: import.meta.env.VITE_TOKEN_UNIT ?? "토큰", mock };
let state = initialState;
let painted = "";

function paint() {
  const html = render(state, view);
  if (html === painted) return;
  painted = html;

  // 같은 화면 안에서 숫자만 바뀐 경우(예: 남은 예산)에는 바뀐 부분만 갈아 끼운다.
  // 전체를 다시 그리면 등장 애니메이션이 또 돌아서 화면이 두 번 뜨는 것처럼 보인다.
  const next = document.createElement("template");
  next.innerHTML = html;
  const incoming = next.content.firstElementChild as HTMLElement | null;
  const current = root.firstElementChild as HTMLElement | null;
  if (current && incoming && current.dataset.screen === incoming.dataset.screen && current.className === incoming.className) {
    root.classList.add("still");
    for (const tag of ["header", "main", "footer"]) {
      const from = incoming.querySelector(`:scope > ${tag}`);
      const to = current.querySelector(`:scope > ${tag}`);
      if (from && to && from.innerHTML !== to.innerHTML) to.replaceWith(from);
    }
  } else {
    root.classList.remove("still");
    root.innerHTML = html;
  }
  updateCountdowns(root, Date.now());
}

function dispatch(event: DisplayEvent) {
  const next = reduce(state, event);
  if (next === state) return;
  state = next;
  paint();
}

const getState = () => state;
const driver: Driver = mock
  ? startMock(getState, dispatch)
  : startKiosk(kioskUrl, getState, dispatch, (config) => {
      if (config.unit) view.unit = config.unit;
      paint();
    });

paint();
setInterval(() => {
  dispatch({ type: "tick", now: Date.now() });
  updateCountdowns(root, Date.now());
}, 250);

// 휴대폰: 화면이 꺼지지 않게 하고, 한 번 누르면 전체 화면으로 바꾼다.
// 화면 꺼짐 방지는 https 또는 localhost 에서만 동작한다. 안 되면 휴대폰 설정에서 화면 자동 꺼짐을 끈다.
if (onPhone) {
  const keepAwake = async () => {
    try {
      await (navigator as any).wakeLock?.request("screen");
    } catch {
      /* 지원하지 않거나 보안 연결이 아님 */
    }
  };
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void keepAwake());
  document.addEventListener(
    "click",
    () => {
      void keepAwake();
      if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.().catch(() => {});
    },
    { once: false },
  );
  void keepAwake();
}

if (mock || params.has("panel")) mountPanel(document.getElementById("panel")!, driver, getState);

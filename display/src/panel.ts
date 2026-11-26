/**
 * 시연용 조작판. 방문객 앱과 카메라 인식을 버튼으로 대신한다. 실제 기기 화면에는 띄우지 않는다.
 */
import { ITEM_LABELS, SETTLE_CHUNK_SIZE } from "../../sdk/return-vault";
import type { Driver } from "./feed";
import type { DisplayState } from "./machine";

export function mountPanel(host: HTMLElement, driver: Driver, getState: () => DisplayState) {
  const counts: Record<number, number> = { 0: 2, 1: 1 };
  let intakeOpen = true;
  let note = "";

  const draw = () => {
    host.innerHTML = `<div class="box">
      <div class="title">시연용 조작판 <small>실제 기기에는 없음</small></div>
      <div class="line"><button data-act="scan">가상 지갑으로 연결</button><button data-act="open">QR 주소 열기</button></div>
      ${[0, 1]
        .map(
          (t) => `<div class="line">${ITEM_LABELS[t]}
            <button data-act="dec" data-type="${t}">−</button><span class="qty">${counts[t]}</span><button data-act="inc" data-type="${t}">+</button></div>`,
        )
        .join("")}
      <div class="line">
        <button class="primary" data-act="recognize">인식·투입 완료</button>
        <button data-act="slow">지급 지연으로</button>
      </div>
      <div class="line">
        <button data-act="intake">${intakeOpen ? "접수 중지" : "접수 재개"}</button>
        <button data-act="reset">초기화</button>
      </div>
      <div class="note">${note}</div>
    </div>`;
  };

  const items = () => [0, 1].flatMap((t) => Array<number>(counts[t]).fill(t));

  host.addEventListener("click", async (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-act]");
    if (!button) return;
    const type = Number(button.dataset.type);
    note = "";
    try {
      switch (button.dataset.act) {
        case "inc":
          counts[type] = Math.min(counts[type] + 1, SETTLE_CHUNK_SIZE * 2);
          break;
        case "dec":
          counts[type] = Math.max(counts[type] - 1, 0);
          break;
        case "open": {
          // QR을 찍었을 때 휴대폰에서 열리는 페이지. PC에 지갑 확장 프로그램이 있으면 실제 지갑으로 연결해 볼 수 있다.
          const link = getState().session?.link ?? getState().session?.qr;
          if (!link) throw new Error("열려 있는 세션이 없습니다");
          window.open(link, "_blank");
          break;
        }
        case "scan":
          await driver.scan();
          break;
        case "recognize":
        case "slow":
          if (items().length === 0) throw new Error("개수를 1개 이상으로");
          await driver.recognize(items(), button.dataset.act === "slow" ? 20_000 : 0);
          break;
        case "intake":
          await driver.setIntake(!intakeOpen);
          intakeOpen = !intakeOpen;
          break;
        case "reset":
          await driver.reset();
          break;
      }
    } catch (e) {
      note = e instanceof Error ? e.message : String(e);
    }
    draw();
  });

  draw();
}

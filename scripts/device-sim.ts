/**
 * 가상 기기. 제어 보드와 카메라 보드가 하는 일을 그대로 흉내 내서, 실물 없이 서버와 화면을 돌려 본다.
 * 펌웨어(firmware/)와 같은 주소·같은 형식으로 서버와 통신한다.
 *
 *   npm run device:sim -- cup bowl          컵 1개, 그릇 1개를 차례로 넣는다
 *   npm run device:sim -- cup stuck:bowl    그릇은 바닥판이 열려도 떨어지지 않는 경우
 *   npm run device:sim -- bin-out cup bin-in cup   수거통을 뺐다가 다시 넣는 경우
 *
 * 동작: cup | bowl | stuck:cup | stuck:bowl | bin-out | bin-in | lid-open | lid-close | wait:초
 * 환경 변수: KIOSK_URL (기본 http://localhost:8787), DEVICE_TOKEN
 */
import type { DeviceReply, DeviceReport, DropResult } from "./lib/bays";
import { renderFrame } from "./lib/test-image";

const URL_BASE = (process.env.KIOSK_URL ?? "http://localhost:8787").replace(/\/$/, "");
const TOKEN = process.env.DEVICE_TOKEN ?? "";
const BAY = { cup: 0, bowl: 1 } as const;
const NAME = ["컵 칸", "그릇 칸"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (text: string) => console.log(`[가상 기기] ${text}`);

// 실물의 상태
const objects = [false, false]; // 칸에 놓인 용기
const stuck = [false, false]; // 열려도 떨어지지 않는 용기
const floorClosed = [true, true];
const bins = [true, true];
let lidClosed = true;
let done: DeviceReport["done"] = [];
let executing: number | null = null;
const finished = new Set<number>();
const outcomes: { bay: number; result: DropResult }[] = [];

const post = (path: string, body: Uint8Array | string, type: string) =>
  fetch(`${URL_BASE}${path}`, { method: "POST", headers: { "content-type": type, "x-device-token": TOKEN }, body: body as BodyInit });

/** 제어 보드: 바닥판을 열고 낙하 센서를 기다렸다가 닫는다. */
async function openCycle(id: number, bay: number) {
  executing = id;
  let result: DropResult;
  if (!lidClosed || !bins[bay]) {
    result = "blocked";
  } else {
    floorClosed[bay] = false;
    await sleep(600); // 서보가 여는 시간
    if (objects[bay] && !stuck[bay]) {
      objects[bay] = false; // 떨어짐 → 낙하 센서가 끊겼다 이어짐
      result = "dropped";
    } else {
      await sleep(2500); // 낙하 대기 시간 초과
      result = "timeout";
    }
    await sleep(500); // 닫는 시간
    floorClosed[bay] = true;
  }
  log(`${NAME[bay]} 열기 #${id} → ${result}`);
  outcomes.push({ bay, result });
  done.push({ id, bay, result });
  finished.add(id);
  executing = null;
}

async function controlLoop() {
  for (;;) {
    const report: DeviceReport = {
      lidClosed,
      fault: null,
      bays: [0, 1].map((bay) => ({ floorClosed: floorClosed[bay], bin: bins[bay] })),
      done,
    };
    try {
      const reply: DeviceReply = await (await post("/device/poll", JSON.stringify(report), "application/json")).json();
      done = done.filter((d) => !reply.ack?.includes(d.id));
      if (reply.open && executing === null && !finished.has(reply.open.id)) void openCycle(reply.open.id, reply.open.bay);
    } catch (e) {
      log(`서버 응답 없음: ${(e as Error).message}`);
    }
    await sleep(250);
  }
}

async function cameraLoop() {
  for (;;) {
    try {
      await post("/device/frame", renderFrame(objects), "image/jpeg");
    } catch {
      /* 다음 장에서 다시 */
    }
    await sleep(500);
  }
}

async function insert(bay: number, isStuck: boolean) {
  const before = outcomes.length;
  objects[bay] = true;
  stuck[bay] = isStuck;
  log(`${NAME[bay]}에 용기를 놓음${isStuck ? " (떨어지지 않는 경우)" : ""}`);
  for (let i = 0; i < 100 && outcomes.length === before; i++) await sleep(200);
  if (outcomes.length === before) log(`${NAME[bay]}: 서버가 열기 명령을 보내지 않음`);
  if (isStuck) {
    await sleep(1500);
    objects[bay] = false;
    stuck[bay] = false;
    log(`${NAME[bay]}에서 용기를 꺼냄`);
  }
  await sleep(2000); // 칸이 비었다고 인정될 때까지
}

async function main() {
  const steps = process.argv.slice(2);
  log(`서버 ${URL_BASE}`);
  void controlLoop();
  void cameraLoop();
  await sleep(2500); // 빈 칸 사진으로 기준을 잡는 시간

  for (const step of steps) {
    const [head, arg] = step.split(":");
    if (head === "cup" || head === "bowl") await insert(BAY[head], false);
    else if (head === "stuck" && (arg === "cup" || arg === "bowl")) await insert(BAY[arg], true);
    else if (head === "bin-out") (bins[0] = bins[1] = false), log("수거통을 뺌"), await sleep(1500);
    else if (head === "bin-in") (bins[0] = bins[1] = true), log("수거통을 넣음"), await sleep(1500);
    else if (head === "lid-open") (lidClosed = false), log("덮개를 엶"), await sleep(1500);
    else if (head === "lid-close") (lidClosed = true), log("덮개를 닫음"), await sleep(1500);
    else if (head === "wait") await sleep(Number(arg) * 1000);
    else throw new Error(`모르는 동작: ${step}`);
  }
  if (steps.length === 0) {
    log("동작 없이 연결만 유지합니다. Ctrl+C로 끝냅니다.");
    await new Promise(() => {});
  }
  log(`끝. 결과: ${outcomes.map((o) => `${NAME[o.bay]} ${o.result}`).join(", ") || "없음"}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

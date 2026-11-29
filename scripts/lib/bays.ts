/**
 * 칸별 수거 흐름. 카메라 판단과 제어 보드 보고를 받아 "언제 바닥판을 열지"와 "수거가 확인됐는지"를 정한다.
 *
 *   빈 칸 ─용기 보임(연속 2장)→ 바닥판 열기 명령 ─낙하 센서 확인→ 수거 완료(보상 대상) ─칸이 비면→ 빈 칸
 *                                         └─ 떨어지지 않음 / 걸림 → 보상 없음, 안내
 *
 * 수거가 확인된 건만 보상 대상이 된다. 사진만으로는 지급하지 않는다.
 * 시간과 입력을 인자로 받는 순수한 클래스라서 보드 없이 테스트할 수 있다.
 *
 * 제어 보드와의 약속 (POST /device/poll, 0.2~0.5초마다):
 *   보드 → 서버  DeviceReport   센서 상태, 끝난 명령의 결과
 *   서버 → 보드  DeviceReply    열 칸(있으면), 결과를 받았다는 확인
 * 보드는 명령 id로 중복을 걸러 같은 명령을 두 번 실행하지 않는다.
 */

export const BAY_COUNT = 2;
/** 칸 번호 = 품목 번호. 0 = 컵, 1 = 그릇. */
export const BAY_LABELS = ["컵 칸", "그릇 칸"];

/** 용기가 보인다고 인정하는 연속 사진 수. 손이 잠깐 지나가는 것을 거른다. */
const SEEN_FRAMES = 2;
/** 칸이 비었다고 인정하는 연속 사진 수. */
const CLEAR_FRAMES = 2;
/** 열기 명령을 보낸 뒤 이 시간 안에 결과가 없으면 실패로 본다. */
export const COMMAND_TIMEOUT_MS = 12_000;
/** 제어 보드 보고가 이 시간 넘게 없으면 연결이 끊긴 것으로 본다. */
const DEVICE_TIMEOUT_MS = 4_000;
/** 카메라 사진이 이 시간 넘게 없으면 연결이 끊긴 것으로 본다. */
const CAMERA_TIMEOUT_MS = 6_000;

export type DropResult = "dropped" | "timeout" | "jam" | "blocked" | "interrupted";

export interface DeviceReport {
  /** 덮개가 닫혀 있는가. */
  lidClosed: boolean;
  /** 보드가 스스로 멈춘 이유. 없으면 null. 복구 버튼을 누르면 풀린다. */
  fault: string | null;
  bays: {
    /** 바닥판이 닫힘 위치에 있는가. */
    floorClosed: boolean;
    /** 수거통이 제자리에 있는가. */
    bin: boolean;
  }[];
  /** 끝난 명령의 결과. 서버가 확인해 줄 때까지 계속 보낸다. */
  done: { id: number; bay: number; result: DropResult }[];
}

export interface DeviceReply {
  /** 지금 열어야 할 칸. 없으면 null. */
  open: { id: number; bay: number } | null;
  /** 결과를 받은 명령 id. 보드는 이 id의 결과를 더 보내지 않는다. */
  ack: number[];
}

/** 사용을 막는 사유. 화면에 그대로 안내한다. */
export type ServiceBlock = "deviceOffline" | "cameraOffline" | "lidOpen" | "binMissing" | "floorOpen" | "jam" | "fault";

export interface BayEvents {
  /** 용기가 보여 바닥판을 열기 시작했다. */
  onScanning(bay: number): void;
  /** 낙하 센서로 수거가 확인됐다. evidence는 감지 순간 사진의 해시. */
  onCollected(bay: number, evidence: Uint8Array | null, id: number): void;
  /** 열었지만 수거를 확인하지 못했다. */
  onMissed(bay: number, result: Exclude<DropResult, "dropped"> | "noResponse", id: number): void;
  /** 사용 불가 사유가 생기거나 바뀌었다. null이면 정상으로 돌아왔다. */
  onService(block: ServiceBlock | null): void;
  allocate?(bay: number, evidence: Uint8Array | null, now: number): number | null;
  recorded?(id: number, bay: number): boolean;
}

type Phase =
  | { kind: "idle"; seen: number }
  | { kind: "opening"; id: number; since: number; evidence: Uint8Array | null; offered: boolean; timedOut?: boolean }
  | { kind: "clearing"; clear: number };

export class BayController {
  private phases: Phase[] = Array.from({ length: BAY_COUNT }, () => ({ kind: "idle", seen: 0 }));
  private report: DeviceReport | null = null;
  private reportAt = -Infinity;
  private frameAt = -Infinity;
  private latestPresence: boolean[] = [];
  private nextId = 1;
  private acked: number[] = [];
  private block: ServiceBlock | null | undefined = undefined;

  constructor(
    private readonly events: BayEvents,
    /** false면 카메라 없이 운영한다 (시험용). */
    private readonly requireCamera = true,
  ) {}

  restore(id: number, bay: number, since: number, evidence: Uint8Array | null): void {
    this.phases[bay] = { kind: "opening", id, since, evidence, offered: true };
  }

  clearResolved(id: number): void {
    this.phases.forEach((phase, bay) => {
      if (phase.kind === "opening" && phase.id === id) this.phases[bay] = { kind: "clearing", clear: 0 };
    });
  }

  /** 지금 사용을 막는 사유. */
  serviceBlock(now: number): ServiceBlock | null {
    const r = this.report;
    if (!r || now - this.reportAt > DEVICE_TIMEOUT_MS) return "deviceOffline";
    if (this.requireCamera && now - this.frameAt > CAMERA_TIMEOUT_MS) return "cameraOffline";
    if (r.fault) return r.fault === "jam" ? "jam" : "fault";
    if (!r.lidClosed) return "lidOpen";
    if (r.bays.some((b) => !b.bin)) return "binMissing";
    // 열기 명령을 수행 중인 칸은 바닥판이 열려 있는 것이 정상이다
    if (r.bays.some((b, i) => !b.floorClosed && this.phases[i].kind !== "opening")) return "floorOpen";
    return null;
  }

  private get busy() {
    return this.phases.some((p) => p.kind === "opening");
  }

  private refreshService(now: number) {
    const block = this.serviceBlock(now);
    if (block !== this.block) {
      this.block = block;
      this.events.onService(block);
    }
  }

  /** 카메라 사진 한 장의 칸별 판단. */
  onFrame(present: boolean[], evidence: Uint8Array | null, now: number) {
    this.frameAt = now;
    this.latestPresence = present.slice(0, BAY_COUNT);
    this.refreshService(now);
    this.latestPresence.forEach((seen, bay) => {
      const phase = this.phases[bay];
      if (phase.kind === "idle") {
        phase.seen = seen ? phase.seen + 1 : 0;
        // 한 번에 한 칸만 연다 (서보 전원 여유, 낙하 확인의 명확성)
        if (phase.seen >= SEEN_FRAMES && !this.busy && this.block === null) {
          const id = this.events.allocate ? this.events.allocate(bay, evidence, now) : this.nextId++;
          if (id === null) return;
          this.phases[bay] = { kind: "opening", id, since: now, evidence, offered: false };
          this.events.onScanning(bay);
        }
      } else if (phase.kind === "opening" && !phase.offered && !seen) {
        this.events.onMissed(bay, "blocked", phase.id);
        this.phases[bay] = { kind: "clearing", clear: 0 };
      } else if (phase.kind === "clearing") {
        phase.clear = seen ? 0 : phase.clear + 1;
        if (phase.clear >= CLEAR_FRAMES) this.phases[bay] = { kind: "idle", seen: 0 };
      }
    });
  }

  /** 제어 보드의 보고를 받고, 보드에 돌려줄 답을 만든다. */
  onPoll(report: DeviceReport, now: number): DeviceReply {
    this.report = report;
    this.reportAt = now;

    for (const done of report.done ?? []) {
      const phase = this.phases[done.bay];
      if (phase?.kind === "opening" && phase.id === done.id) {
        if (done.result === "dropped") this.events.onCollected(done.bay, phase.evidence, done.id);
        else this.events.onMissed(done.bay, done.result, done.id);
        this.phases[done.bay] = { kind: "clearing", clear: 0 };
      } else if (!this.events.recorded?.(done.id, done.bay) && !this.acked.includes(done.id)) {
        continue;
      }
      if (!this.acked.includes(done.id)) this.acked.push(done.id);
    }
    if (this.acked.length > 16) this.acked = this.acked.slice(-16);

    this.tick(now);
    const opening = this.phases.findIndex((p) => p.kind === "opening");
    const phase = this.phases[opening];
    let open: DeviceReply["open"] = null;
    if (phase?.kind === "opening" && !phase.timedOut && this.block === null && this.latestPresence[opening]) {
      phase.offered = true;
      open = { id: phase.id, bay: opening };
    }
    return { open, ack: [...this.acked] };
  }

  /** 주기적으로 부른다. 응답 없는 명령과 끊긴 연결을 정리한다. */
  tick(now: number) {
    this.phases.forEach((phase, bay) => {
      if (phase.kind === "opening" && !phase.timedOut && now - phase.since > COMMAND_TIMEOUT_MS) {
        phase.timedOut = true;
        this.events.onMissed(bay, "noResponse", phase.id);
      }
    });
    this.refreshService(now);
  }

  /** 점검용: 지금 상태. */
  snapshot(now: number) {
    return {
      block: this.serviceBlock(now),
      phases: this.phases.map((p) => p.kind),
      deviceSeenMsAgo: Number.isFinite(this.reportAt) ? now - this.reportAt : null,
      cameraSeenMsAgo: Number.isFinite(this.frameAt) ? now - this.frameAt : null,
      report: this.report,
    };
  }
}

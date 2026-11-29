import { randomBytes } from "node:crypto";
import { existsSync, fsyncSync, openSync, closeSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { COMMAND_TIMEOUT_MS, type DropResult } from "./bays";

export interface ReturnRecord {
  returnId: string;
  itemType: number;
  amount: string;
  evidenceHash?: string;
  paid?: { signature: string | null };
}

export interface Visit {
  id: string;
  token: string;
  expiresAt: number;
  recipient: string | null;
  items: ReturnRecord[];
  attempt?: { raw: string; signature: string; lastValidBlockHeight: number; itemIds: string[] };
  review?: boolean;
  settleAfter?: number;
}

interface Command {
  id: number;
  bay: number;
  visitId: string;
  issuedAt: number;
  item: ReturnRecord;
  result?: DropResult;
  resolution?: "collected" | "notCollected";
}

interface JournalState {
  scope: string;
  nextId: number;
  active: string | null;
  visits: Visit[];
  commands: Command[];
}

export class ReturnJournal {
  state: JournalState;
  private pendingSync = false;

  constructor(private readonly path: string | undefined, scope: string) {
    this.state = path && existsSync(path)
      ? JSON.parse(readFileSync(path, "utf8")) as JournalState
      : { scope, nextId: 1, active: null, visits: [], commands: [] };
    if (this.state.scope !== scope || !Array.isArray(this.state.visits) || !Array.isArray(this.state.commands) ||
        !Number.isSafeInteger(this.state.nextId) || this.state.nextId < 1) {
      throw new Error("수거 원장이 현재 캠페인과 기기에 맞지 않습니다");
    }
  }

  // 파일을 교체하고 디렉터리까지 동기화한 뒤 수신을 확인한다.
  update(edit: (state: JournalState) => void): void {
    this.ensureDurable();
    const next = structuredClone(this.state);
    edit(next);
    if (this.path) {
      const temp = `${this.path}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flush: true });
      renameSync(temp, this.path);
      this.pendingSync = process.platform !== "win32";
    }
    this.state = next;
    this.ensureDurable();
  }

  ensureDurable(): void {
    if (!this.pendingSync || !this.path) return;
    const directory = openSync(dirname(this.path), "r");
    try { fsyncSync(directory); } finally { closeSync(directory); }
    this.pendingSync = false;
  }

  open(id: string, expiresAt: number): Visit {
    const visit: Visit = { id, expiresAt, token: randomBytes(18).toString("base64url"), recipient: null, items: [] };
    this.update((state) => {
      state.visits = state.visits.filter((v) => v.items.length > 0 || state.commands.some((command) => command.visitId === v.id));
      state.active = id;
      state.visits.push(visit);
    });
    return visit;
  }

  get active(): Visit | undefined {
    return this.state.visits.find((visit) => visit.id === this.state.active);
  }

  visit(id: string): Visit {
    const visit = this.state.visits.find((v) => v.id === id);
    if (!visit) throw new Error("반납 세션을 찾지 못했습니다");
    return visit;
  }

  editVisit(id: string, edit: (visit: Visit) => void): void {
    this.update((state) => edit(state.visits.find((visit) => visit.id === id)!));
  }

  command(bay: number, item: ReturnRecord, issuedAt: number): number {
    const { nextId, active } = this.state;
    if (!active || nextId > 0xffffffff) throw new Error("기기 명령 ID를 발급할 수 없습니다");
    this.update((state) => {
      state.nextId++;
      state.commands.push({ id: nextId, bay, issuedAt, visitId: active, item });
    });
    return nextId;
  }

  complete(id: number, bay: number, result: DropResult, claimExpiresAt: number): Visit | undefined {
    const known = this.state.commands.find((command) => command.id === id && command.bay === bay);
    if (!known || known.result !== undefined) return;
    this.update((state) => {
      state.commands.find((command) => command.id === id)!.result = result;
      if (result !== "dropped") return;
      const visit = state.visits.find((v) => v.id === known.visitId)!;
      visit.items.push(known.item);
      if (!visit.recipient) visit.expiresAt = claimExpiresAt;
    });
    return result === "dropped" ? this.visit(known.visitId) : undefined;
  }

  resolve(id: number, collected: boolean, claimExpiresAt: number): Visit | undefined {
    const known = this.state.commands.find((command) => command.id === id && this.needsReview(command));
    if (!known) return;
    this.update((state) => {
      const command = state.commands.find((entry) => entry.id === id)!;
      command.result = "interrupted";
      command.resolution = collected ? "collected" : "notCollected";
      const visit = state.visits.find((v) => v.id === known.visitId)!;
      if (collected) {
        visit.items.push(known.item);
        if (!visit.recipient) visit.expiresAt = claimExpiresAt;
      }
    });
    return this.visit(known.visitId);
  }

  needsReview(command: Command, now = Date.now()): boolean {
    return (command.result === undefined && now - command.issuedAt > COMMAND_TIMEOUT_MS) ||
      (command.result === "interrupted" && !command.resolution);
  }
}

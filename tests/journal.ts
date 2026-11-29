import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";

import { AdmissionQuote } from "../scripts/lib/admission-quote";
import { ReturnJournal } from "../scripts/lib/journal";

describe("수거 원장", () => {
  it("재시작과 세션 전환 이후에도 수거 기록과 명령 ID를 유지한다", () => {
    const folder = mkdtempSync(join(tmpdir(), "return-journal-"));
    const path = join(folder, "state.json");
    try {
      let journal = new ReturnJournal(path, "campaign/device");
      const first = journal.open("first", 100);
      const id = journal.command(0, { returnId: "drop-one", itemType: 0, amount: "100" }, 10);
      journal = new ReturnJournal(path, "campaign/device");
      assert.equal(journal.state.commands[0].result, undefined);
      assert.equal(journal.complete(id, 0, "dropped", 300)?.items[0].returnId, "drop-one");
      assert.equal(journal.complete(id, 0, "dropped", 300), undefined);
      journal.open("next", 400);
      const secondId = journal.command(1, { returnId: "drop-two", itemType: 1, amount: "150" }, 20);
      assert.ok(secondId > id);
      journal = new ReturnJournal(path, "campaign/device");
      assert.equal(journal.visit(first.id).token, first.token);
      assert.equal(journal.visit(first.id).items.length, 1);
      assert.equal(journal.active?.id, "next");
      assert.throws(() => new ReturnJournal(path, "another device"), /기기에 맞지 않습니다/);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("실제 낙하가 불명확한 명령은 운영자가 결정할 때까지 지급 대상이 되지 않는다", () => {
    const journal = new ReturnJournal(undefined, "campaign/device");
    journal.open("active", 100);
    const id = journal.command(0, { returnId: "uncertain", itemType: 0, amount: "100" }, Date.now());
    journal.complete(id, 0, "interrupted", 300);
    assert.equal(journal.active?.items.length, 0);
    assert.equal(journal.resolve(id, true, 400)?.items[0].returnId, "uncertain");
    assert.equal(journal.resolve(id, true, 400), undefined);
  });
});

describe("반납 접수 잔액", () => {
  it("지급 확인 전에 시작한 조회는 늦게 도착해도 이전 잔액을 복원하지 않는다", async () => {
    type Quote = NonNullable<AdmissionQuote["current"]>;
    const requests: ((quote: Quote) => void)[] = [];
    const cache = new AdmissionQuote(() => new Promise<Quote>((resolve) => requests.push(resolve)));
    const quote = (balance: bigint): Quote => ({
      view: { rates: [100n, 150n], status: "active", vaultBalance: balance }, limit: 100n, deviceActive: true,
    });
    const obsolete = cache.refresh();
    cache.invalidate();
    requests[0](quote(100n));
    await obsolete;
    assert.equal(cache.current, null);
    assert.equal(requests.length, 2);
    requests[1](quote(0n));
    await setImmediate();
    assert.equal((cache.current as Quote | null)?.view.vaultBalance, 0n);
  });
});

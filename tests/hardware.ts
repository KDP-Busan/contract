import { assert } from "chai";

import { BayController, type DeviceReport, type ServiceBlock } from "../scripts/lib/bays";
import { PresenceDetector, parseRois } from "../scripts/lib/presence";
import { renderFrame } from "../scripts/lib/test-image";

describe("presence (칸에 용기가 있는지)", () => {
  it("빈 칸은 없음, 용기가 놓인 칸만 있음으로 본다", () => {
    const detector = new PresenceDetector();
    assert.deepEqual(detector.feed(renderFrame([false, false])).map((r) => r.present), [false, false], "첫 장은 기준");
    assert.deepEqual(detector.feed(renderFrame([false, false])).map((r) => r.present), [false, false]);
    assert.deepEqual(detector.feed(renderFrame([true, false])).map((r) => r.present), [true, false]);
    assert.deepEqual(detector.feed(renderFrame([false, true])).map((r) => r.present), [false, true]);
    assert.deepEqual(detector.feed(renderFrame([true, true])).map((r) => r.present), [true, true]);
    assert.deepEqual(detector.feed(renderFrame([false, false])).map((r) => r.present), [false, false]);
  });

  it("조명이 조금 변하는 정도는 용기로 보지 않는다", () => {
    const detector = new PresenceDetector();
    detector.feed(renderFrame([false, false], { brightness: 110 }));
    for (const brightness of [112, 115, 117, 120, 118]) {
      const readings = detector.feed(renderFrame([false, false], { brightness }));
      assert.deepEqual(readings.map((r) => r.present), [false, false], `밝기 ${brightness}`);
    }
  });

  it("기준을 다시 잡으면 지금 사진이 빈 상태가 된다", () => {
    const detector = new PresenceDetector();
    detector.feed(renderFrame([false, false]));
    assert.isTrue(detector.feed(renderFrame([true, false]))[0].present);
    detector.rebaseline(0);
    assert.isFalse(detector.feed(renderFrame([true, false]))[0].present);
  });

  it("칸 영역 설정을 읽는다", () => {
    assert.deepEqual(parseRois("0,0,0.5,1;0.5,0,0.5,1"), [
      { x: 0, y: 0, w: 0.5, h: 1 },
      { x: 0.5, y: 0, w: 0.5, h: 1 },
    ]);
    assert.isUndefined(parseRois(undefined));
    assert.throws(() => parseRois("0,0,2,1"));
  });
});

describe("bay controller (칸별 수거 흐름)", () => {
  const ok = (extra: Partial<DeviceReport> = {}): DeviceReport => ({
    lidClosed: true,
    fault: null,
    bays: [
      { floorClosed: true, bin: true },
      { floorClosed: true, bin: true },
    ],
    done: [],
    ...extra,
  });

  function setup() {
    const log: string[] = [];
    let block: ServiceBlock | null | undefined;
    const controller = new BayController({
      onScanning: (bay) => log.push(`scanning ${bay}`),
      onCollected: (bay) => log.push(`collected ${bay}`),
      onMissed: (bay, result) => log.push(`missed ${bay} ${result}`),
      onService: (b) => (block = b),
    });
    let now = 1_000_000;
    const step = (ms = 250) => (now += ms);
    // 보드와 카메라가 붙어 정상 상태가 될 때까지
    controller.onPoll(ok(), now);
    controller.onFrame([false, false], null, step());
    controller.onPoll(ok(), step());
    return { controller, log, getBlock: () => block, step, time: () => now };
  }

  it("용기가 연속으로 보이면 그 칸을 열고, 낙하가 확인돼야 수거 완료다", () => {
    const { controller, log, step } = setup();
    controller.onFrame([true, false], null, step());
    assert.isNull(controller.onPoll(ok(), step()).open, "한 장만으로는 열지 않는다");
    controller.onFrame([true, false], null, step());
    const reply = controller.onPoll(ok(), step());
    assert.deepInclude(reply.open, { bay: 0 });
    assert.deepEqual(log, ["scanning 0"]);

    // 여는 동안에는 바닥판이 열려 있어도 고장이 아니다
    const opening = ok({ bays: [{ floorClosed: false, bin: true }, { floorClosed: true, bin: true }] });
    assert.deepInclude(controller.onPoll(opening, step()).open, { id: reply.open!.id });

    const after = controller.onPoll(ok({ done: [{ id: reply.open!.id, bay: 0, result: "dropped" }] }), step());
    assert.isNull(after.open);
    assert.include(after.ack, reply.open!.id);
    assert.deepEqual(log, ["scanning 0", "collected 0"]);

    // 같은 결과를 또 받아도 두 번 세지 않는다
    controller.onPoll(ok({ done: [{ id: reply.open!.id, bay: 0, result: "dropped" }] }), step());
    assert.deepEqual(log, ["scanning 0", "collected 0"]);
  });

  it("칸이 비기 전에는 같은 칸을 다시 열지 않는다", () => {
    const { controller, log, step } = setup();
    controller.onFrame([true, false], null, step());
    controller.onFrame([true, false], null, step());
    const id = controller.onPoll(ok(), step()).open!.id;
    controller.onPoll(ok({ done: [{ id, bay: 0, result: "timeout" }] }), step());
    assert.deepEqual(log, ["scanning 0", "missed 0 timeout"]);

    for (let i = 0; i < 4; i++) controller.onFrame([true, false], null, step()); // 용기가 그대로 있음
    assert.isNull(controller.onPoll(ok(), step()).open);
    controller.onFrame([false, false], null, step());
    controller.onFrame([false, false], null, step()); // 꺼냄
    controller.onFrame([true, false], null, step());
    controller.onFrame([true, false], null, step()); // 다시 넣음
    assert.deepInclude(controller.onPoll(ok(), step()).open, { bay: 0 });
  });

  it("한 번에 한 칸만 연다", () => {
    const { controller, log, step } = setup();
    controller.onFrame([true, true], null, step());
    controller.onFrame([true, true], null, step());
    const first = controller.onPoll(ok(), step()).open!;
    assert.equal(first.bay, 0);
    assert.deepEqual(log, ["scanning 0"]);
    controller.onPoll(ok({ done: [{ id: first.id, bay: 0, result: "dropped" }] }), step());
    controller.onFrame([false, true], null, step());
    const second = controller.onPoll(ok(), step()).open!;
    assert.equal(second.bay, 1);
    assert.notEqual(second.id, first.id);
  });

  it("덮개가 열렸거나 수거통이 없으면 열지 않고 사유를 알린다", () => {
    const { controller, log, getBlock, step } = setup();
    assert.isNull(getBlock());
    controller.onPoll(ok({ lidClosed: false }), step());
    assert.equal(getBlock(), "lidOpen");
    controller.onFrame([true, false], null, step());
    controller.onFrame([true, false], null, step());
    assert.isNull(controller.onPoll(ok({ lidClosed: false }), step()).open);
    assert.deepEqual(log, []);

    controller.onPoll(ok({ bays: [{ floorClosed: true, bin: false }, { floorClosed: true, bin: true }] }), step());
    assert.equal(getBlock(), "binMissing");
    controller.onPoll(ok({ fault: "jam" }), step());
    assert.equal(getBlock(), "jam");
    controller.onPoll(ok(), step());
    assert.isNull(getBlock());
  });

  it("보드나 카메라가 조용해지면 연결 끊김으로 본다", () => {
    const { controller, getBlock, step } = setup();
    controller.onFrame([false, false], null, step(5000));
    controller.tick(step(100));
    assert.equal(getBlock(), "deviceOffline");
    controller.onPoll(ok(), step());
    assert.isNull(getBlock());
    controller.onPoll(ok(), step(3000));
    controller.onPoll(ok(), step(3500));
    assert.equal(getBlock(), "cameraOffline");
  });

  it("열기 명령에 답이 없으면 실패로 정리한다", () => {
    const { controller, log, step } = setup();
    controller.onFrame([true, false], null, step());
    controller.onFrame([true, false], null, step());
    controller.onPoll(ok(), step());
    for (let i = 0; i < 7; i++) {
      controller.onPoll(ok(), step(2000));
      controller.onFrame([true, false], null, step(10));
      controller.tick(step(10));
    }
    assert.deepEqual(log, ["scanning 0", "missed 0 noResponse"]);
  });

  it("카메라가 끊기면 미발송 열기 명령을 보류하고 늦은 낙하도 한 번만 확인한다", () => {
    const { controller, log, step } = setup();
    controller.onFrame([true, false], null, step());
    controller.onFrame([true, false], null, step());
    const id = controller.onPoll(ok(), step()).open!.id;
    const offline = controller.onPoll(ok(), step(7000));
    assert.isNull(offline.open);
    controller.onFrame([false, false], null, step());
    assert.isNull(controller.onPoll(ok(), step()).open);
    controller.tick(step(6000));
    const unrelated = controller.onPoll(ok({ done: [{ id: id + 100, bay: 0, result: "dropped" }] }), step());
    assert.notInclude(unrelated.ack, id + 100);
    const reported = ok({ done: [{ id, bay: 0, result: "dropped" }] });
    assert.include(controller.onPoll(reported, step()).ack, id);
    assert.include(controller.onPoll(reported, step()).ack, id);
    assert.deepEqual(log, ["scanning 0", "missed 0 noResponse", "collected 0"]);
  });

  it("카메라 복구 후 실제 빈 칸에는 끊기기 전 열기 명령을 보내지 않는다", () => {
    const { controller, log, step } = setup();
    controller.onFrame([true, false], null, step());
    controller.onFrame([true, false], null, step());
    assert.isNull(controller.onPoll(ok(), step(7000)).open);
    controller.onFrame([false, false], null, step());
    assert.isNull(controller.onPoll(ok(), step()).open);
    assert.deepEqual(log, ["scanning 0", "missed 0 blocked"]);
    controller.onFrame([false, false], null, step());
    controller.onFrame([false, false], null, step());
    controller.onFrame([true, false], null, step());
    controller.onFrame([true, false], null, step());
    assert.deepInclude(controller.onPoll(ok(), step()).open, { id: 2, bay: 0 });
  });

  it("저장에 실패한 낙하는 ACK를 보내지 않고 해당 보고를 다시 처리한다", () => {
    let attempts = 0;
    const controller = new BayController({
      onScanning() {}, onMissed() {}, onService() {},
      onCollected() { if (++attempts === 1) throw new Error("storage unavailable"); },
    });
    controller.restore(55, 0, 0, null);
    const report = ok({ done: [{ id: 55, bay: 0, result: "dropped" }] });
    assert.throws(() => controller.onPoll(report, 100), "storage unavailable");
    assert.include(controller.onPoll(report, 200).ack, 55);
    assert.include(controller.onPoll(report, 300).ack, 55);
    assert.equal(attempts, 2);
  });
});

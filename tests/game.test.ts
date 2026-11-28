import { describe, expect, it } from "vitest";
import { LEVELS, getLevel } from "../src/levels";
import { PlanRunner, planLabel, editorPlan, explainBeat } from "../src/plan";
import { GameSession, runPlan } from "../src/session";
import type { Direction } from "../src/engine";

describe("reference plans", () => {
  it.each(LEVELS.map((level) => [level.id, level] as const))(
    "%s wins exactly on the plan's final beat",
    (_id, level) => {
      const { session, wonAtTick } = runPlan(level, level.solution);
      expect(wonAtTick).toBe(level.solution.length);
      expect(session.state.won).toBe(true);
      // All three flaps idle, on target, rings empty.
      for (const spec of level.flaps) {
        const flap = session.state.flaps[spec.id];
        expect(flap?.active).toBeNull();
        expect(flap?.queue).toHaveLength(0);
        expect(spec.cycle[flap?.position ?? -1]).toBe(level.target[spec.id]);
      }
    },
  );

  it("platform-bell is forgiving: the easy plan works without buffering", () => {
    const level = getLevel("platform-bell");
    const { session } = runPlan(level, level.solution);
    expect(session.records.every((record) => record.pulls.every((pull) => pull.result.ok))).toBe(true);
    expect(session.records[2]?.pulls).toHaveLength(0);
  });

  it("reversed-night genuinely needs buffering and a blank beat", () => {
    const level = getLevel("reversed-night");
    const { session } = runPlan(level, level.solution);
    const queued = session.records.flatMap((record) =>
      record.pulls.flatMap((pull) => pull.result.arrivals.filter((a) => a.mode === "queued")),
    );
    expect(queued.length).toBeGreaterThanOrEqual(1);
    const loadedFromQueue = session.records.flatMap((record) =>
      record.report.finishes.filter((finish) => finish.startedQueued !== null),
    );
    expect(loadedFromQueue.length).toBeGreaterThanOrEqual(1);
    expect(session.records.some((record) => record.pulls.length === 0)).toBe(true);
  });
});

describe("beat order is explained through the UI-facing record", () => {
  it("records phases in registration then advance order", () => {
    const level = getLevel("platform-bell");
    const session = new GameSession(level);
    session.stage("link", 1);
    session.stage("clock-lever", 1);
    const outcome = session.commitBeat();
    const line = explainBeat(level, outcome.record, outcome.state);
    expect(line[0]).toContain("登记");
    expect(line.some((text) => text.startsWith("传动"))).toBe(true);
    expect(line[line.length - 1]?.startsWith("判定")).toBe(true);
    // The record carries what was thrown so the "上一拍" panel can show it.
    expect(outcome.record.pulls.map((pull) => pull.leverId)).toEqual(["link", "clock-lever"]);
  });

  it("when a turn finishes and a queued action starts, the new action waits a beat", () => {
    const level = getLevel("reversed-night");
    const session = new GameSession(level);
    // Beat 1: start every flap.
    session.stage("reverse", 1);
    session.stage("lamp-lever", 1);
    session.commitBeat();
    // Beat 2: board is idle (1 page), clock is still turning and takes the
    // queued action; the lamp finishes and stops with an empty ring.
    session.stage("reverse", 1);
    const outcome = session.commitBeat();
    const loaded = outcome.record.report.finishes.find((finish) => finish.flapId === "clock");
    expect(loaded?.startedQueued).toEqual({ dir: -1, pages: 2 });
    // The queued action does not move on the beat it was loaded.
    const clock = outcome.state.flaps.clock;
    expect(clock?.active?.remaining).toBe(2);
    const text = explainBeat(level, outcome.record, outcome.state);
    expect(text.some((line) => line.includes("等待位接上下一个动作"))).toBe(true);
  });

  it("refuses a throw to a zero-wait flap while it turns, and says why", () => {
    const level = getLevel("reversed-night");
    const session = new GameSession(level);
    session.stage("lamp-lever", 1);
    session.commitBeat();
    session.stage("lamp-lever", 1);
    const outcome = session.commitBeat();
    const pull = outcome.record.pulls[0];
    expect(pull?.result.ok).toBe(false);
    expect(pull?.result.blockedFlapLabel).toBe("尾灯");
    const text = explainBeat(level, outcome.record, outcome.state);
    expect(text.some((line) => line.includes("拒绝"))).toBe(true);
  });
});

describe("playback, step and undo share one rule", () => {
  it("stepping the same beats gives byte-identical state to playAll", () => {
    const level = getLevel("reversed-night");
    const stepped = new PlanRunner(level, level.solution);
    let steps = 0;
    while (!stepped.won && stepped.nextBeat) {
      stepped.step();
      steps += 1;
    }
    expect(steps).toBe(level.solution.length);
    const played = new PlanRunner(level, level.solution);
    const result = played.runAll();
    expect(result.wonAt).toBe(level.solution.length);
    expect(stepped.fingerprint()).toBe(played.fingerprint());
  });

  it("undo restores tick, turning pages, remaining pages and wait queues", () => {
    const level = getLevel("reversed-night");
    const runner = new PlanRunner(level, level.solution);
    runner.step();
    const afterOne = runner.fingerprint();
    runner.step();
    const afterTwo = runner.fingerprint();
    const undone = runner.undo();
    expect(undone?.record?.tick).toBe(2);
    expect(runner.fingerprint()).toBe(afterOne);
    expect(runner.executed).toBe(1);
    // Re-running the same beat reproduces the exact same state.
    runner.step();
    expect(runner.fingerprint()).toBe(afterTwo);
  });

  it("undo after winning un-wins and can be re-played to the same beat", () => {
    const level = getLevel("platform-bell");
    const runner = new PlanRunner(level, level.solution);
    runner.runAll();
    expect(runner.won).toBe(true);
    expect(runner.executed).toBe(3);
    runner.undo();
    expect(runner.won).toBe(false);
    expect(runner.session.state.tick).toBe(2);
    runner.step();
    expect(runner.won).toBe(true);
    expect(runner.executed).toBe(3);
  });

  it("reset keeps the plan but restores every flap to its start", () => {
    const level = getLevel("platform-bell");
    const runner = new PlanRunner(level, level.solution);
    runner.step();
    runner.step();
    runner.reset(true);
    for (const spec of level.flaps) {
      const flap = runner.session.state.flaps[spec.id];
      expect(spec.cycle[flap?.position ?? -1]).toBe(spec.start);
      expect(flap?.active).toBeNull();
      expect(flap?.queue).toHaveLength(0);
    }
    expect(runner.executed).toBe(0);
    expect(runner.plan).toHaveLength(3);
    runner.runAll();
    expect(runner.won).toBe(true);
  });

  it("staging a beat then stepping appends it to the plan", () => {
    const level = getLevel("platform-bell");
    const runner = new PlanRunner(level);
    runner.setStage("link", 1);
    runner.setStage("clock-lever", 1);
    const outcome = runner.step();
    expect(outcome?.source).toBe("staged");
    // After the staged beat was appended and executed it becomes plan index 1.
    expect(runner.plan).toHaveLength(1);
    expect(runner.executed).toBe(1);
    expect(runner.executed).toBe(runner.plan.length);
    expect(runner.hasEditor).toBe(false);
    expect(runner.session.records[0]?.pulls.map((pull) => pull.leverId)).toEqual([
      "link",
      "clock-lever",
    ]);
  });
});

describe("win requires the identical beat and empty rings", () => {
  it("passing the target without settling does not win", () => {
    const level = getLevel("reversed-night");
    const runner = new PlanRunner(level);
    // First beat starts every flap; at the end of beat 1 clock sits on "fish",
    // the clock target for some intermediate configurations. Force-check the
    // judge rule directly: a turning flap can never win even if its face matches.
    runner.setStage("reverse", 1);
    runner.step();
    const state = runner.session.state;
    expect(state.won).toBe(false);
    for (const spec of level.flaps) {
      const flap = state.flaps[spec.id];
      const face = spec.cycle[flap?.position ?? -1];
      const target = level.target[spec.id];
      if (face === target) {
        // If it matched, it must still have been turning or carrying a queue.
        expect(flap?.active !== null || flap?.queue.length !== 0).toBe(true);
      }
    }
  });

  it("a flap that is on target but holding a queued action does not win", () => {
    const level = getLevel("reversed-night");
    const session = new GameSession(level);
    // Beat 1: board starts (1 page). Beat 2: board reaches "moon" (its target)
    // and stops, but the clock queues a follow-up on the same beat.
    session.stage("reverse", 1);
    session.commitBeat();
    session.stage("reverse", 1);
    const outcome = session.commitBeat();
    const board = outcome.state.flaps.board;
    expect(level.target.board).toBe("moon");
    expect(level.flaps[0]?.cycle[board?.position ?? -1]).toBe("moon");
    // The clock had a queued action loaded exactly this beat, so the judge
    // must not accept a win even though the board is on target.
    const clockFinish = outcome.record.report.finishes.find((f) => f.flapId === "clock");
    expect(clockFinish?.startedQueued).toEqual({ dir: -1, pages: 2 });
    expect(outcome.won).toBe(false);
  });
});

describe("deterministic replay is provable from the same plan", () => {
  it.each(LEVELS.map((level) => [level.id, level] as const))(
    "%s replays to the same tick three times",
    (_id, level) => {
      const fingerprints: string[] = [];
      const wins: (number | null)[] = [];
      for (let i = 0; i < 3; i += 1) {
        const result = runPlan(level, level.solution);
        fingerprints.push(result.session.fingerprint());
        wins.push(result.wonAtTick);
      }
      expect(new Set(fingerprints).size).toBe(1);
      expect(new Set(wins)).toEqual(new Set([level.solution.length]));
    },
  );

  it("the plan-label and editor round-trip through a planned step", () => {    const level = getLevel("platform-bell");
    const runner = new PlanRunner(level);
    const dirs: Direction = 1;
    runner.setStage("link", dirs);
    expect(planLabel(level, editorPlan(runner.editor))).toBe("联杆→");
    runner.clearEditor();
    expect(planLabel(level, editorPlan(runner.editor))).toBe("空拍");
  });
});

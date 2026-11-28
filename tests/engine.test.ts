import { describe, expect, it } from "vitest";
import {
  advanceBeat,
  initialState,
  LevelError,
  pullLever,
  serializeState,
  validateLevel,
  type LevelSpec,
} from "../src/engine";
import { getLevel } from "../src/levels";
import { GameSession } from "../src/session";

describe("engine invariants", () => {
  it("rejects a level whose target symbol is outside the cycle", () => {
    const level: LevelSpec = {
      id: "bad",
      name: "bad",
      tagline: "",
      hint: "",
      flaps: [
        {
          id: "a",
          label: "A",
          cycle: ["moon", "star"],
          start: "moon",
          travel: 1,
          waitSlots: 0,
        },
      ],
      levers: [{ id: "l", label: "L", flaps: [{ flapId: "a" }] }],
      target: { a: "bell" },
    };
    expect(() => validateLevel(level)).toThrow(LevelError);
  });

  it("does not mutate the input state when pulling or advancing", () => {
    const level = getLevel("platform-bell");
    const state = initialState(level);
    const frozenFlaps = JSON.stringify(state.flaps);
    pullLever(state, level, "link", 1);
    advanceBeat(state, level);
    expect(JSON.stringify(state.flaps)).toBe(frozenFlaps);
    expect(state.tick).toBe(0);
  });

  it("refuses a second throw on the same lever in the same beat", () => {
    const level = getLevel("platform-bell");
    let state = initialState(level);
    const first = pullLever(state, level, "link", 1);
    state = first.state;
    expect(first.result.ok).toBe(true);
    const second = pullLever(state, level, "link", 1);
    expect(second.result.ok).toBe(false);
    expect(second.result.reason).toContain("本拍已经扳过");
  });

  it("does not deliver to the shared lever's other flap when the wait ring is full", () => {
    // Reversed-night's lamp has zero wait slots, so it refuses while turning;
    // link it to a flap with a slot to prove atomic rejection is per-lever.
    const level: LevelSpec = {
      id: "atomic",
      name: "atomic",
      tagline: "",
      hint: "",
      flaps: [
        { id: "a", label: "A", cycle: ["moon", "star", "bell", "anchor"], start: "moon", travel: 2, waitSlots: 1 },
        { id: "b", label: "B", cycle: ["moon", "star", "bell", "anchor"], start: "moon", travel: 2, waitSlots: 0 },
      ],
      levers: [{ id: "l", label: "L", flaps: [{ flapId: "a" }, { flapId: "b" }] }],
      target: { a: "star", b: "star" },
    };
    let state = initialState(level);
    state = advanceBeat(pullLever(state, level, "l", 1).state, level).state;
    // Beat 2: a still turning, can take one queued action; b has no slots and refuses.
    const outcome = pullLever(state, level, "l", 1);
    expect(outcome.result.ok).toBe(false);
    expect(outcome.result.blockedFlapId).toBe("b");
    expect(outcome.state.flaps.a?.queue).toHaveLength(0);
    expect(outcome.state.flaps.b?.queue).toHaveLength(0);
    // The refused throw still consumes the lever for this beat.
    expect(outcome.state.thrown.l).toBe(true);
    expect(pullLever(outcome.state, level, "l", 1).result.ok).toBe(false);
  });
});

describe("serialization is stable for replay", () => {
  it("same plan gives the same fingerprint every time", () => {
    const level = getLevel("reversed-night");
    const run = (): string => {
      const session = new GameSession(level);
      for (const beat of level.solution) {
        for (const [leverId, dir] of Object.entries(beat)) {
          session.stage(leverId, dir as -1 | 1);
        }
        session.commitBeat();
      }
      return serializeState(level, session.state);
    };
    const first = run();
    const second = run();
    expect(first).toBe(second);
    expect(first).toContain("won=4");
  });
});

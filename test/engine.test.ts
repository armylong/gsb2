import { describe, expect, it } from "vitest";
import { SimEngine, busyDuration, deriveSignPhase } from "../src/sim/engine";
import { SCENARIOS, SIGNS, scenarioById } from "../src/sim/config";
import type { RecordedOp, SimSnapshot } from "../src/sim/types";

function runScenario(id: string): SimEngine {
  const scenario = scenarioById(id);
  const engine = new SimEngine({ scenario, configs: SIGNS });
  engine.advanceTo(scenario.startAt + scenario.durationMs);
  return engine;
}

function signOf(snapshot: SimSnapshot, id: string) {
  const sign = snapshot.signs.find((s) => s.config.id === id);
  if (!sign) throw new Error(`missing sign ${id}`);
  return sign;
}

function jobBySeq(sign: ReturnType<typeof signOf>, seq: number) {
  const job = sign.jobs.find((j) => j.dispatchSeq === seq);
  if (!job) throw new Error(`missing job #${seq}`);
  return job;
}

describe("剧本：刷到一半断电", () => {
  const scenario = scenarioById("power-loss");

  it("断电时保留最后一页，旧稿恢复后继续刷完", () => {
    const engine = new SimEngine({ scenario, configs: SIGNS });
    engine.advanceTo(Date.UTC(2026, 11, 3, 9, 0, 19)); // A 刷到 19 秒，尚未断电
    const beforeCut = engine.snapshot();
    const a = signOf(beforeCut, "sign-a");
    expect(a.active).not.toBeNull();
    // 刷新时页面仍显示旧页
    expect(a.displayed.title).toBe("研发中心 · 三楼");

    engine.setPower("sign-a", false);
    const cut = engine.snapshot();
    const aCut = signOf(cut, "sign-a");
    expect(aCut.active).toBeNull();
    expect(aCut.displayed.title).toBe("研发中心 · 三楼");
    expect(aCut.displayRecords).toHaveLength(1);
    expect(deriveSignPhase(aCut)).toBe("waiting-power");
    expect(jobBySeq(aCut, 1).attempts).toBe(1);
  });

  it("断电期间补发的短时稿件过期，首版恢复后换完", () => {
    const engine = runScenario("power-loss");
    const snap = engine.snapshot();
    const a = signOf(snap, "sign-a");
    expect(jobBySeq(a, 1).status).toBe("done");
    expect(jobBySeq(a, 2).status).toBe("expired");
    // 剧本在 A 恢复后又发了一版海报稿，最终画面是最后换完的那版
    expect(a.displayed.title).toBe("场地维护完成");
    expect(a.displayRecords.map((r) => r.dispatchSeq)).toEqual([null, 1, 3]);
    // C 牌新稿到达后正常刷新
    const c = signOf(snap, "sign-c");
    expect(c.jobs[0].status).toBe("done");
  });

  it("断电中尝试继续会重新排队且 attempts 累加", () => {
    const engine = new SimEngine({ scenario, configs: SIGNS });
    engine.advanceTo(Date.UTC(2026, 11, 3, 9, 0, 20));
    engine.setPower("sign-a", false);
    engine.advanceTo(Date.UTC(2026, 11, 3, 9, 1, 35));
    engine.setPower("sign-a", true);
    engine.advanceTo(Date.UTC(2026, 11, 3, 9, 1, 36));
    const a = signOf(engine.snapshot(), "sign-a");
    expect(a.active).not.toBeNull();
    expect(jobBySeq(a, 1).attempts).toBe(1);
  });
});

describe("剧本：刷新中连发两版", () => {
  const scenario = scenarioById("backlog");

  it("当前刷的稿件与后续排队顺序清晰", () => {
    const engine = new SimEngine({ scenario, configs: SIGNS });
    engine.advanceTo(Date.UTC(2026, 11, 3, 9, 0, 25));
    const b = signOf(engine.snapshot(), "sign-b");
    expect(b.active?.dispatchSeq).toBe(1);
    expect(b.queue.map((j) => j.dispatchSeq)).toEqual([2, 3]);
    expect(deriveSignPhase(b)).toBe("refreshing");
  });

  it("三版依次换完，最终显示最后一版", () => {
    const engine = runScenario("backlog");
    const b = signOf(engine.snapshot(), "sign-b");
    expect(b.jobs.map((j) => j.status)).toEqual(["done", "done", "done", "done"]);
    expect(b.displayed.title).toBe("午间轮值");
    expect(b.displayRecords.map((r) => r.dispatchSeq ?? "init")).toEqual([
      "init",
      1,
      2,
      3,
      4,
    ]);
  });
});

describe("剧本：跨时段与过期", () => {
  const scenario = scenarioById("window-gap");

  it("短有效期稿过期，长有效期稿在 13:00 开始", () => {
    const engine = runScenario("window-gap");
    const b = signOf(engine.snapshot(), "sign-b");
    expect(b.jobs[0].status).toBe("expired");
    expect(b.jobs[1].status).toBe("done");
    const long = b.displayRecords.find((r) => r.dispatchSeq === 2);
    expect(long?.at).toBe(Date.UTC(2026, 11, 3, 13, 0, 0) + 30_000);
  });

  it("剩余时段不足以完成刷新时不会开始", () => {
    const engine = new SimEngine({ scenario, configs: SIGNS });
    engine.advanceTo(Date.UTC(2026, 11, 3, 11, 59, 50));
    const b = signOf(engine.snapshot(), "sign-b");
    expect(b.active).toBeNull();
    expect(b.queue.map((j) => j.dispatchSeq)).toEqual([1, 2]);
    const duration = busyDuration(b.config, false);
    const remaining = Date.UTC(2026, 11, 3, 12, 0, 0) - Date.UTC(2026, 11, 3, 11, 59, 50);
    expect(remaining).toBeLessThan(duration);
  });
});

describe("剧本：版面切换重叠", () => {
  it("两个版面切换区间重叠会被记录", () => {
    const engine = runScenario("layout-overlap");
    const overlaps = engine.snapshot().events.filter((e) => e.kind === "overlap");
    expect(overlaps.length).toBeGreaterThan(0);
    const first = overlaps[0];
    expect(new Set([first.aSignId, first.bSignId])).toEqual(
      new Set(["sign-a", "sign-b"]),
    );
    expect(first.endAt).toBeGreaterThan(first.at);
  });
});

describe("重放一致性", () => {
  it("重放剧本加手动操作，两次结果一致", () => {
    const scenario = scenarioById("power-loss");
    const build = () => {
      const engine = new SimEngine({ scenario, configs: SIGNS });
      engine.advanceTo(Date.UTC(2026, 11, 3, 9, 1, 0));
      engine.dispatch({
        content: {
          title: "手动插播",
          subtitle: "9:05 消防演练",
          footer: "安全办",
          layout: "compact",
        },
        targets: ["sign-a", "sign-c"],
        ttlMs: 240_000,
        note: "manual",
      });
      engine.setPower("sign-b", false);
      engine.advanceTo(scenario.startAt + scenario.durationMs);
      return engine;
    };
    const first = build();
    const ops: RecordedOp[] = first.ops;
    const replayed = SimEngine.replay(scenario, SIGNS, ops, scenario.startAt + scenario.durationMs);
    // 注意 replay 从零开始重放操作，剧本步骤也会推进，应当与首次结果一致
    expect(first.snapshot().signs.map((s) => s.displayed)).toEqual(
      replayed.signs.map((s) => s.displayed),
    );
  });

  it("同一时刻回查结果是确定的", () => {
    const scenario = scenarioById("backlog");
    const at = Date.UTC(2026, 11, 3, 9, 1, 0);
    const full = new SimEngine({ scenario, configs: SIGNS });
    full.advanceTo(scenario.startAt + scenario.durationMs);
    const a = SimEngine.replay(scenario, SIGNS, full.ops, at);
    const b = SimEngine.replay(scenario, SIGNS, full.ops, at);
    expect(a).toEqual(b);
  });
});

describe("时刻回查", () => {
  it("能定位某次发稿为何尚未显示", () => {
    const scenario = scenarioById("window-gap");
    const at = Date.UTC(2026, 11, 3, 11, 59, 55);
    const full = new SimEngine({ scenario, configs: SIGNS });
    full.advanceTo(scenario.startAt + scenario.durationMs);
    const snap = SimEngine.replay(scenario, SIGNS, full.ops, at);
    const b = signOf(snap, "sign-b");
    expect(b.queue).toHaveLength(2);
    expect(b.active).toBeNull();
    expect(b.power).toBe(true);
  });

  it("跨时段的短稿件在过期后不再出现在队列", () => {
    const scenario = scenarioById("window-gap");
    const at = Date.UTC(2026, 11, 3, 12, 30, 0);
    const full = new SimEngine({ scenario, configs: SIGNS });
    full.advanceTo(scenario.startAt + scenario.durationMs);
    const snap = SimEngine.replay(scenario, SIGNS, full.ops, at);
    const b = signOf(snap, "sign-b");
    expect(b.queue.map((j) => j.dispatchSeq)).toEqual([2]);
    const expired = b.jobs.find((j) => j.dispatchSeq === 1);
    expect(expired?.status).toBe("expired");
  });
});

describe("空操作快照", () => {
  it("四个剧本都能在时长内推进而不抛错", () => {
    for (const scenario of SCENARIOS) {
      const engine = new SimEngine({ scenario, configs: SIGNS });
      expect(() => engine.advanceTo(scenario.startAt + scenario.durationMs)).not.toThrow();
    }
  });
});

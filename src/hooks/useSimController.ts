import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SimEngine } from "../sim/engine";
import { SIGNS, scenarioById } from "../sim/config";
import type {
  DispatchInput,
  RecordedOp,
  Scenario,
  SimSnapshot,
} from "../sim/types";

const TICK_MS = 80;

export type Speed = 1 | 2 | 5 | 10;

export interface Controller {
  snapshot: SimSnapshot;
  scenario: Scenario;
  playing: boolean;
  speed: Speed;
  ended: boolean;
  ops: RecordedOp[];
  setSpeed: (speed: Speed) => void;
  togglePlay: () => void;
  reset: () => void;
  seek: (target: number) => void;
  send: (input: DispatchInput) => void;
  setPower: (signId: string, on: boolean) => void;
  replay: () => void;
  inspectAt: (target: number) => SimSnapshot;
}

function createEngine(scenario: Scenario, scripted = true): SimEngine {
  return new SimEngine({ scenario, configs: SIGNS, scripted });
}

/**
 * 按操作日志重放到 target。剧本步骤由剧本自动产生，手动操作在这里补放。
 * 由于引擎的 opSeq 与日志的顺序一一对应，source 为 manual 的条目需重新入账，
 * 否则后续的 seek 会丢失手动操作。
 */
function replayInto(
  engine: SimEngine,
  ops: RecordedOp[],
  target: number,
  scripted: boolean,
): void {
  for (const op of ops) {
    if (op.at > target) break;
    if (op.at < engine.now) continue;
    // 剧本引擎会自己按时间触发剧本步骤，日志里 source=script 的条目跳过
    if (scripted && op.source === "script") continue;
    engine.advanceTo(op.at);
    if (op.kind === "dispatch") engine.dispatch(op.input, true);
    else engine.setPower(op.signId, op.on, true);
  }
  engine.advanceTo(target);
}

export function useSimController(scenarioId: string): Controller {
  const scenario = useMemo(() => scenarioById(scenarioId), [scenarioId]);
  const engineRef = useRef<SimEngine>(createEngine(scenario));
  const [snapshot, setSnapshot] = useState<SimSnapshot>(() =>
    engineRef.current.snapshot(),
  );
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeedState] = useState<Speed>(1);
  const [ops, setOps] = useState<RecordedOp[]>([]);
  const [ended, setEnded] = useState(false);

  const speedRef = useRef(speed);
  speedRef.current = speed;

  /** 将引擎内部状态同步给 React。 */
  const sync = useCallback(() => {
    const engine = engineRef.current;
    setSnapshot(engine.snapshot());
    setOps(engine.ops);
    setEnded(engine.now >= engine.endAt);
  }, []);

  /** 从剧本起点重放到 target：剧本按时间自动推进，手动操作只取 target 之前的。 */
  const rebuild = useCallback(
    (target: number, savedOps: RecordedOp[]) => {
      const fresh = createEngine(scenario);
      replayInto(fresh, savedOps, target, true);
      engineRef.current = fresh;
    },
    [scenario],
  );

  useEffect(() => {
    engineRef.current = createEngine(scenario);
    setSnapshot(engineRef.current.snapshot());
    setOps([]);
    setPlaying(false);
    setEnded(false);
  }, [scenario]);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const timer = window.setInterval(() => {
      const engine = engineRef.current;
      const wall = performance.now();
      const delta = (wall - last) * speedRef.current;
      last = wall;
      const target = Math.min(engine.now + delta, engine.endAt);
      engine.advanceTo(target);
      const next = engine.snapshot();
      setSnapshot(next);
      setOps(engine.ops);
      if (engine.now >= engine.endAt) {
        setPlaying(false);
        setEnded(true);
      }
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [playing]);

  const togglePlay = useCallback(() => {
    const engine = engineRef.current;
    if (engine.now >= engine.endAt && !playing) return;
    setPlaying((p) => !p);
  }, [playing]);

  /** 回到内置剧本的起点：待办、事件、操作记录全部清空。 */
  const reset = useCallback(() => {
    engineRef.current = createEngine(scenario);
    setSnapshot(engineRef.current.snapshot());
    setOps([]);
    setPlaying(false);
    setEnded(false);
  }, [scenario]);

  const seek = useCallback(
    (target: number) => {
      setPlaying(false);
      const clamped = Math.max(
        scenario.startAt,
        Math.min(target, scenario.startAt + scenario.durationMs),
      );
      rebuild(clamped, engineRef.current.ops);
      sync();
    },
    [rebuild, scenario, sync],
  );

  const send = useCallback(
    (input: DispatchInput) => {
      engineRef.current.dispatch(input, true);
      sync();
    },
    [sync],
  );

  const setPower = useCallback(
    (signId: string, on: boolean) => {
      engineRef.current.setPower(signId, on, true);
      sync();
    },
    [sync],
  );

  /** 从操作日志重放一遍（不再触发剧本），用于核对结果一致。 */
  const replay = useCallback(() => {
    const currentOps = engineRef.current.ops;
    const fresh = createEngine(scenario, false);
    replayInto(fresh, currentOps, scenario.startAt + scenario.durationMs, false);
    engineRef.current = fresh;
    setSnapshot(fresh.snapshot());
    setOps(fresh.ops);
    setPlaying(false);
    setEnded(true);
  }, [scenario]);

  /** 只读回查某一时刻，不改变当前模拟状态。 */
  const inspectAt = useCallback(
    (target: number) => {
      const clamped = Math.max(
        scenario.startAt,
        Math.min(target, scenario.startAt + scenario.durationMs),
      );
      const fresh = createEngine(scenario, false);
      replayInto(fresh, engineRef.current.ops, clamped, false);
      return fresh.snapshot();
    },
    [scenario],
  );

  const setSpeed = useCallback((next: Speed) => {
    setSpeedState(next);
  }, []);

  return {
    snapshot,
    scenario,
    playing,
    speed,
    ended,
    ops,
    setSpeed,
    togglePlay,
    reset,
    seek,
    send,
    setPower,
    replay,
    inspectAt,
  };
}

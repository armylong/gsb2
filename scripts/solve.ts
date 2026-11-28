/**
 * Reference solver / replay checker.
 *
 *   npm run solve            # verify the built-in reference plans
 *   npm run solve -- --bfs   # also brute-force short plans for each level
 *
 * The BFS path is a useful sanity check that the reference plans are not
 * accidentally relying on some state the UI cannot reproduce.
 */
import { LEVELS, type BeatPlan } from "../src/levels";
import { GameSession, runPlan } from "../src/session";
import {
  advanceBeat,
  initialState,
  pullLever,
  type Direction,
  type GameState,
  type LevelSpec,
} from "../src/engine";

function describeBeat(level: LevelSpec, state: GameState, tick: number): string {
  const flaps = level.flaps
    .map((flap) => {
      const s = state.flaps[flap.id];
      if (!s) return `${flap.id}=?`;
      const sym = flap.cycle[s.position] ?? "?";
      const turning = s.active
        ? `转${s.active.dir === 1 ? "→" : "←"}余${s.active.remaining}/${s.active.pages}`
        : "静";
      const queued = s.queue.length ? ` 等待[${s.queue.map((a) => a.pages).join(",")}]` : "";
      return `${flap.label}:${sym} ${turning}${queued}`;
    })
    .join(" | ");
  return `拍${tick} [${flaps}]`;
}

function replayReference(): boolean {
  let ok = true;
  for (const level of LEVELS) {
    console.log(`\n关 ${level.id} — ${level.name}`);
    const expected = level.solution.length;
    const result = runPlan(level, level.solution, (outcome, session) => {
      const pulls =
        outcome.record.pulls
          .map((pull) => `${pull.leverLabel}${pull.dir === 1 ? "→" : "←"}`)
          .join(" ") || "（空拍）";
      console.log(`  ${describeBeat(level, outcome.state, outcome.state.tick)}  ${pulls}`);
      if (session.won && outcome.state.tick !== expected) {
        console.log(`  ! 提前过关：拍${outcome.state.tick}，参考计划有 ${expected} 拍`);
      }
    });
    const wonTick = result.wonAtTick;
    const atLastBeat = wonTick === expected && result.session.won;
    console.log(
      `  => 过关于拍 ${wonTick ?? "未过关"}（参考计划 ${expected} 拍，最后一拍过关：${atLastBeat ? "是" : "否"}）`,
    );
    ok &&= atLastBeat;
  }
  return ok;
}

interface BfsNode {
  state: GameState;
  plan: BeatPlan[];
}

function bfs(level: LevelSpec, maxBeats: number): BeatPlan[] | null {
  const leverIds = level.levers.map((lever) => lever.id);
  const beats: Record<string, Direction | null>[] = [];
  const choices = new Set<string>();
  // Enumerate every subset of levers and every direction combination.
  function walk(index: number, plan: Record<string, Direction | null>) {
    if (index === leverIds.length) {
      choices.add(JSON.stringify(plan));
      return;
    }
    const id = leverIds[index] as string;
    plan[id] = null;
    walk(index + 1, plan);
    plan[id] = 1;
    walk(index + 1, plan);
    plan[id] = -1;
    walk(index + 1, plan);
  }
  walk(0, {});
  for (const raw of choices) beats.push(JSON.parse(raw) as Record<string, Direction | null>);

  let frontier: BfsNode[] = [{ state: initialState(level), plan: [] }];
  for (let depth = 1; depth <= maxBeats; depth += 1) {
    const next: BfsNode[] = [];
    const seen = new Set<string>();
    for (const node of frontier) {
      for (const beat of beats) {
        let state = node.state;
        for (const lever of level.levers) {
          const dir = beat[lever.id];
          if (dir === undefined || dir === null) continue;
          state = pullLever(state, level, lever.id, dir).state;
        }
        state = advanceBeat(state, level).state;
        if (state.won) {
          return [...node.plan, beat as BeatPlan];
        }
        const key = JSON.stringify(state);
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({ state, plan: [...node.plan, beat as BeatPlan] });
      }
    }
    frontier = next;
  }
  return null;
}

const args = process.argv.slice(2);
const referenceOk = replayReference();
console.log(`\n参考计划全部在最后一拍过关: ${referenceOk ? "是" : "否"}`);

if (args.includes("--bfs")) {
  for (const level of LEVELS) {
    console.log(`\nBFS ${level.id} ...`);
    const plan = bfs(level, 8);
    if (!plan) {
      console.log("  8 拍内无解");
      continue;
    }
    console.log(`  最短 ${plan.length} 拍: ${plan.map((beat) => JSON.stringify(beat)).join(" → ")}`);
    const replay = new GameSession(level);
    for (const beat of plan) {
      for (const [leverId, dir] of Object.entries(beat)) replay.stage(leverId, dir);
      replay.commitBeat();
    }
    console.log(`  重放：拍${replay.state.tick}，过关=${replay.won}`);
  }
}

process.exit(referenceOk ? 0 : 1);

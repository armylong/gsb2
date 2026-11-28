import type { Direction, PullResult, TickReport } from "./engine";
import type { GameState } from "./engine";
import { GameSession, type BeatRecord, type CommitOutcome, type PullRecord } from "./session";

export type BeatPlan = Record<string, Direction>;

export interface StepOutcome extends CommitOutcome {
  readonly beatIndex: number;
  readonly source: "planned" | "staged";
}

/**
 * Owns the beat program and the session that executes it.
 *
 * Playback, single-step and undo all operate on the same GameSession: a beat is
 * always registration -> advance -> judge via commitBeat(), and undo restores
 * the snapshot taken at the start of that beat (turning pages, remaining pages,
 * wait queues and the beat counter included).
 */
export class PlanRunner {
  readonly session: GameSession;
  private _plan: BeatPlan[];
  private _executed = 0;
  private _editor: Record<string, Direction | null>;
  private _sources: ("planned" | "staged")[] = [];

  constructor(level: GameSession["level"], plan: readonly BeatPlan[] = []) {
    this.session = new GameSession(level);
    this._plan = plan.map((beat) => ({ ...beat }));
    this._editor = emptyEditor(level);
  }

  get plan(): readonly BeatPlan[] {
    return this._plan;
  }

  get executed(): number {
    return this._executed;
  }

  get editor(): Readonly<Record<string, Direction | null>> {
    return this._editor;
  }

  get won(): boolean {
    return this.session.won;
  }

  get canUndo(): boolean {
    return this._executed > 0;
  }

  get hasFuturePlan(): boolean {
    return this._plan.length > this._executed;
  }

  get hasEditor(): boolean {
    return Object.values(this._editor).some((dir) => dir !== null);
  }

  get nextBeat(): { beat: BeatPlan; index: number; source: "planned" | "staged" } | null {
    if (this.won) return null;
    if (this._executed < this._plan.length) {
      const beat = this._plan[this._executed];
      if (!beat) return null;
      return { beat, index: this._executed, source: "planned" };
    }
    if (this.hasEditor) {
      return { beat: editorPlan(this._editor), index: this._plan.length, source: "staged" };
    }
    return null;
  }

  stage(leverId: string, dir: Direction): void {
    if (!(leverId in this._editor)) return;
    this._editor[leverId] = this._editor[leverId] === dir ? null : dir;
  }

  setStage(leverId: string, dir: Direction | null): void {
    if (!(leverId in this._editor)) return;
    this._editor[leverId] = dir;
  }

  clearEditor(): void {
    this._editor = emptyEditor(this.session.level);
  }

  /** Appends the staged beat to the program without running it. */
  appendEditor(): boolean {
    if (!this.hasEditor) return false;
    this._plan.push(editorPlan(this._editor));
    this.clearEditor();
    return true;
  }

  appendEmptyBeat(): void {
    this._plan.push({});
  }

  /** Removes the last not-yet-executed beat. Never removes history. */
  removeLastFuture(): boolean {
    if (this._plan.length <= this._executed) return false;
    this._plan.pop();
    return true;
  }

  step(): StepOutcome | null {
    const next = this.nextBeat;
    if (!next) return null;
    let source: "planned" | "staged" = next.source;
    if (next.source === "staged") {
      this._plan.push({ ...next.beat });
      this.clearEditor();
      source = "staged";
    }
    for (const [leverId, dir] of Object.entries(next.beat)) {
      this.session.stage(leverId, dir);
    }
    const outcome = this.session.commitBeat();
    this._executed = this.session.state.tick;
    this._sources.push(source);
    return { ...outcome, beatIndex: next.index, source };
  }

  undo(): { record: BeatRecord | null; state: GameState; won: boolean } | null {
    const undone = this.session.undo();
    if (!undone) return null;
    this._executed = this.session.state.tick;
    const source = this._sources.pop();
    // Undo restores the registration that was pending when the beat was
    // committed: if it was a hand-staged beat, the staged levers come back so
    // the player can re-throw exactly the same beat.
    this.clearEditor();
    if (source === "staged") {
      for (const [leverId, dir] of Object.entries(this.session.pending)) {
        if (dir !== null && dir !== undefined) this._editor[leverId] = dir;
      }
    }
    return { record: undone, state: this.session.state, won: this.session.won };
  }

  /** Reset to the level's initial state; keeps the program by default. */
  reset(keepPlan = true): void {
    this.session.reset();
    this._executed = 0;
    this._sources = [];
    this.clearEditor();
    if (!keepPlan) {
      this._plan = [];
    }
  }

  loadPlan(plan: readonly BeatPlan[], resetSession = true): void {
    if (resetSession) this.session.reset();
    this._executed = resetSession ? 0 : this._executed;
    this._sources = [];
    this._plan = plan.map((beat) => ({ ...beat }));
    this.clearEditor();
  }

  /** A snapshot of the full current state for replay proofs. */
  fingerprint(): string {
    return this.session.fingerprint();
  }

  /** Runs the remaining program synchronously, recording every beat. */
  runAll(): { outcomes: StepOutcome[]; wonAt: number | null } {
    const outcomes: StepOutcome[] = [];
    while (!this.won) {
      const next = this.step();
      if (!next) break;
      outcomes.push(next);
    }
    return { outcomes, wonAt: this.won ? this.session.state.tick : null };
  }
}

export function editorPlan(editor: Readonly<Record<string, Direction | null>>): BeatPlan {
  const beat: BeatPlan = {};
  for (const [leverId, dir] of Object.entries(editor)) {
    if (dir !== null) beat[leverId] = dir;
  }
  return beat;
}

function emptyEditor(level: GameSession["level"]): Record<string, Direction | null> {
  const editor: Record<string, Direction | null> = {};
  for (const lever of level.levers) editor[lever.id] = null;
  return editor;
}

/** Describes one beat in Chinese, including exactly who did and did not get the action. */
export function explainBeat(
  level: GameSession["level"],
  record: { tick: number; pulls: readonly PullRecord[]; report: TickReport; won: boolean },
  state: GameState,
): string[] {
  const lines: string[] = [];
  const flapLabel = (flapId: string): string => {
    const flap = level.flaps.find((candidate) => candidate.id === flapId);
    return flap?.label ?? flapId;
  };
  const leverLabel = (leverId: string): string => {
    const lever = level.levers.find((candidate) => candidate.id === leverId);
    return lever?.label ?? leverId;
  };
  const dirText = (dir: Direction): string => (dir === 1 ? "正拨 →" : "反拨 ←");

  if (record.pulls.length === 0) {
    lines.push("这一拍没有扳动拨杆，只让所有在转的牌各翻一页。");
  }

  const finishedQueued = new Map<string, { dir: Direction; pages: number }>();
  for (const finish of record.report.finishes) {
    if (finish.startedQueued) finishedQueued.set(finish.flapId, finish.startedQueued);
  }

  // Registration.
  for (const pull of record.pulls) {
    const lever = leverLabel(pull.leverId);
    if (!pull.result.ok) {
      lines.push(`登记：${lever} ${dirText(pull.dir)} — 拒绝。${pull.result.reason ?? ""}`);
      continue;
    }
    for (const arrival of pull.result.arrivals) {
      const flap = flapLabel(arrival.flapId);
      const pages = arrival.action.pages;
      const direction = dirText(arrival.action.dir);
      if (arrival.mode === "started") {
        lines.push(
          `登记：${lever} ${dirText(pull.dir)} 送到${flap} — 空闲，立刻开始转动（${pages} 拍，${direction}）。`,
        );
      } else {
        lines.push(
          `登记：${lever} ${dirText(pull.dir)} 送到${flap} — 还在转，动作暂存进等待位（${pages} 拍，${direction}）。`,
        );
      }
    }
  }

  // Advance + settle.
  for (const move of record.report.moves) {
    const flap = flapLabel(move.flapId);
    const finish = record.report.finishes.find((candidate) => candidate.flapId === move.flapId);
    if (!finish) {
      lines.push(`传动：${flap} 翻一页（${move.dir === 1 ? "→" : "←"}），这段还剩 ${move.remainingAfter} 拍。`);
      continue;
    }
    const loaded = finishedQueued.get(move.flapId);
    if (loaded) {
      lines.push(
        `传动：${flap} 翻完最后一页并停下；同一拍从等待位接上下一个动作（${loaded.pages} 拍，${dirText(loaded.dir)}），下一拍才动。`,
      );
    } else {
      lines.push(`传动：${flap} 翻完最后一页并停下。`);
    }
  }

  // Judge.
  if (record.won) {
    lines.push(`判定：三块牌都在目标图案、没有在转的牌、等待位全部清空 → 第 ${record.tick} 拍过关。`);
    return lines;
  }
  const reasons: string[] = [];
  for (const spec of level.flaps) {
    const flap = state.flaps[spec.id];
    if (!flap) continue;
    const targetSymbol = level.target[spec.id];
    const target = targetSymbol === undefined ? -1 : spec.cycle.indexOf(targetSymbol);
    const bits: string[] = [];
    if (flap.position !== target) bits.push("不在目标图案");
    if (flap.active !== null) bits.push(`还在转（这段余 ${flap.active.remaining} 拍）`);
    if (flap.queue.length > 0) bits.push(`等待位有 ${flap.queue.length} 个动作`);
    if (bits.length > 0) reasons.push(`${spec.label} ${bits.join("、")}`);
  }
  lines.push(
    reasons.length > 0
      ? `判定：未过关 — ${reasons.join("；")}。`
      : "判定：未过关 — 继续下一拍。",
  );
  return lines;
}

/** Human label for a pull, reused by the plan chips and the log headline. */
export function pullLabel(level: GameSession["level"], pull: PullRecord): string {
  const lever = level.levers.find((candidate) => candidate.id === pull.leverId);
  const name = lever?.label ?? pull.leverId;
  return `${name}${pull.dir === 1 ? "→" : "←"}${pull.result.ok ? "" : "✕"}`;
}

export function planLabel(level: GameSession["level"], beat: BeatPlan): string {
  const parts: string[] = [];
  for (const lever of level.levers) {
    const dir = beat[lever.id];
    if (dir === undefined || dir === null) continue;
    parts.push(`${lever.label}${dir === 1 ? "→" : "←"}`);
  }
  return parts.length > 0 ? parts.join("  ") : "空拍";
}

export type { PullResult };

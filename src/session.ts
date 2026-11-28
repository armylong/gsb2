import {
  advanceBeat,
  initialState,
  pullLever,
  serializeState,
  type Direction,
  type GameState,
  type LevelSpec,
  type PullResult,
  type TickReport,
} from "./engine";

export type Pending = Record<string, Direction | null>;

export interface PullRecord {
  readonly leverId: string;
  readonly leverLabel: string;
  readonly dir: Direction;
  readonly result: PullResult;
}

export interface BeatRecord {
  /** Tick value reached after this beat's advance. */
  readonly tick: number;
  readonly pulls: readonly PullRecord[];
  readonly report: TickReport;
  readonly won: boolean;
}

interface Snapshot {
  readonly state: GameState;
  readonly pending: Pending;
  readonly recordsLength: number;
}

export interface CommitOutcome {
  readonly record: BeatRecord;
  readonly state: GameState;
  readonly won: boolean;
}

function emptyPending(level: LevelSpec): Pending {
  const pending: Pending = {};
  for (const lever of level.levers) pending[lever.id] = null;
  return pending;
}

function clonePending(pending: Pending): Pending {
  return { ...pending };
}

/**
 * A thin state machine shared by the canvas UI, the demo player, and tests.
 *
 * Every way of advancing the game (play, step, demo) calls commitBeat, so they
 * all obey the identical registration -> advance -> judge order. Undo restores
 * a deep snapshot: beat count, turning pages, remaining pages and wait queues.
 */
export class GameSession {
  readonly level: LevelSpec;
  private _state: GameState;
  private _pending: Pending;
  private _history: Snapshot[] = [];
  private _records: BeatRecord[] = [];

  constructor(level: LevelSpec) {
    this.level = level;
    this._state = initialState(level);
    this._pending = emptyPending(level);
  }

  get state(): GameState {
    return this._state;
  }

  get pending(): Readonly<Pending> {
    return this._pending;
  }

  get records(): readonly BeatRecord[] {
    return this._records;
  }

  get lastRecord(): BeatRecord | null {
    return this._records[this._records.length - 1] ?? null;
  }

  get canUndo(): boolean {
    return this._history.length > 0;
  }

  get won(): boolean {
    return this._state.won;
  }

  /** Stages a lever direction for the current beat. Staging again replaces it. */
  stage(leverId: string, dir: Direction): boolean {
    if (this._state.won) return false;
    if (!(leverId in this._pending)) return false;
    this._pending[leverId] = dir;
    return true;
  }

  /** Registration phase, then one advance, then judging: one complete beat. */
  commitBeat(): CommitOutcome {
    const snapshot: Snapshot = {
      state: cloneStateDeep(this._state),
      pending: clonePending(this._pending),
      recordsLength: this._records.length,
    };
    this._history.push(snapshot);

    const pulls: PullRecord[] = [];
    let state = this._state;
    for (const lever of this.level.levers) {
      const dir = this._pending[lever.id];
      if (dir === null || dir === undefined) continue;
      const outcome = pullLever(state, this.level, lever.id, dir);
      state = outcome.state;
      pulls.push({
        leverId: lever.id,
        leverLabel: lever.label,
        dir,
        result: outcome.result,
      });
    }

    const advanced = advanceBeat(state, this.level);
    this._state = advanced.state;
    // New beat: registration starts empty; the previous beat's throws are now
    // visible only in the record, which the UI prints as "上一拍扳过什么".
    this._pending = emptyPending(this.level);
    const record: BeatRecord = {
      tick: this._state.tick,
      pulls,
      report: advanced.report,
      won: this._state.won,
    };
    this._records.push(record);

    return { record, state: this._state, won: this._state.won };
  }

  undo(): BeatRecord | null {
    const snapshot = this._history.pop();
    if (!snapshot) return null;
    const undone = this._records[this._records.length - 1] ?? null;
    this._records.length = snapshot.recordsLength;
    this._state = snapshot.state;
    this._pending = snapshot.pending;
    return undone;
  }

  reset(): void {
    this._state = initialState(this.level);
    this._pending = emptyPending(this.level);
    this._history = [];
    this._records = [];
  }

  /** Snapshot string for deterministic replay tests. */
  fingerprint(): string {
    return serializeState(this.level, this._state);
  }
}

function cloneStateDeep(state: GameState): GameState {
  const flaps: GameState["flaps"] = {};
  for (const [id, flap] of Object.entries(state.flaps)) {
    flaps[id] = {
      position: flap.position,
      active: flap.active ? { ...flap.active } : null,
      queue: flap.queue.map((action) => ({ ...action })),
    };
  }
  return {
    tick: state.tick,
    flaps,
    thrown: { ...state.thrown },
    won: state.won,
    winTick: state.winTick,
  };
}

/** Applies the reference plan beat by beat using the ordinary beat rule. */
export function runPlan(
  level: LevelSpec,
  plan: readonly Readonly<Record<string, Direction>>[],
  afterBeat?: (outcome: CommitOutcome, session: GameSession) => void,
): { session: GameSession; wonAtTick: number | null } {
  const session = new GameSession(level);
  for (const beat of plan) {
    for (const [leverId, dir] of Object.entries(beat)) session.stage(leverId, dir);
    const outcome = session.commitBeat();
    afterBeat?.(outcome, session);
    if (outcome.won) return { session, wonAtTick: outcome.state.tick };
  }
  return { session, wonAtTick: session.won ? session.state.tick : null };
}

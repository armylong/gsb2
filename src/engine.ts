/**
 * Pure, deterministic engine for the station's split-flap puzzle.
 *
 * A "beat" (拍) has two phases with a fixed order:
 *   1. REGISTRATION (登记): the player throws levers. Each lever can be thrown
 *      once per beat. A throw is delivered atomically to every flap on that
 *      lever. Idle flaps start turning; turning flaps put the action in their
 *      wait ring (or the throw is refused).
 *   2. ADVANCE (传动): every turning flap flips exactly one page. A flap that
 *      reaches zero remaining pages finishes; if it has queued actions, the
 *      front action is then loaded (but its first page flips on the NEXT beat).
 *      Then the win condition is evaluated.
 *
 * Nothing here touches the DOM, so the same rules can be replayed exactly in
 * tests, in the browser, or from the solver script.
 */

export type Direction = -1 | 1;

export type SymbolId =
  | "moon"
  | "star"
  | "bell"
  | "anchor"
  | "fish"
  | "leaf";

export const SYMBOLS: readonly SymbolId[] = [
  "moon",
  "star",
  "bell",
  "anchor",
  "fish",
  "leaf",
];

export interface FlapSpec {
  readonly id: string;
  readonly label: string;
  /** Fixed cyclic order of pages. */
  readonly cycle: readonly SymbolId[];
  /** Symbol visible before the first beat. */
  readonly start: SymbolId;
  /** Pages flipped per loaded action. */
  readonly travel: number;
  /** How many loaded actions may wait while this flap is already turning. */
  readonly waitSlots: number;
}

export interface LeverFlapSpec {
  readonly flapId: string;
  /** If true, throws on this lever arrive mirrored on this flap. */
  readonly invertDirection?: boolean;
  /** Overrides the flap's own travel for this lever. */
  readonly travel?: number;
}

export interface LeverSpec {
  readonly id: string;
  readonly label: string;
  /** Flaps driven by this lever, in delivery order. */
  readonly flaps: readonly LeverFlapSpec[];
}

export interface LevelSpec {
  readonly id: string;
  readonly name: string;
  readonly tagline: string;
  readonly hint: string;
  readonly flaps: readonly FlapSpec[];
  readonly levers: readonly LeverSpec[];
  /** Required final symbol for each flap. */
  readonly target: Readonly<Record<string, SymbolId>>;
}

export interface LoadedAction {
  readonly dir: Direction;
  readonly pages: number;
}

export interface ActiveTurn {
  readonly dir: Direction;
  readonly pages: number;
  readonly remaining: number;
}

export interface FlapState {
  /** Index into the flap's cycle, at the current beat boundary. */
  position: number;
  /** Non-null while a rotation is under way. */
  active: ActiveTurn | null;
  /** Loaded actions waiting behind the active rotation. FIFO. */
  queue: LoadedAction[];
}

export interface GameState {
  /** Number of beats already advanced. */
  tick: number;
  flaps: Record<string, FlapState>;
  /** Levers already thrown during the registration phase of this beat. */
  thrown: Record<string, boolean>;
  won: boolean;
  /** Beat on which the win condition became true. */
  winTick: number | null;
}

export interface Arrival {
  readonly flapId: string;
  readonly mode: "started" | "queued";
  readonly action: LoadedAction;
}

export interface PullResult {
  readonly ok: boolean;
  readonly leverId: string;
  readonly leverLabel: string;
  readonly thrownDir: Direction;
  readonly reason?: string;
  readonly blockedFlapId?: string;
  readonly blockedFlapLabel?: string;
  readonly arrivals: readonly Arrival[];
}

export interface FlapMove {
  readonly flapId: string;
  readonly from: number;
  readonly to: number;
  readonly dir: Direction;
  readonly remainingAfter: number;
}

export interface FlapFinish {
  readonly flapId: string;
  /** The action that was loaded from the wait ring, if there was one. */
  readonly startedQueued: LoadedAction | null;
}

export interface TickReport {
  readonly tick: number;
  readonly moves: readonly FlapMove[];
  readonly finishes: readonly FlapFinish[];
  readonly won: boolean;
}

export class LevelError extends Error {}

/** Validates a level so a bad cycle index can never reach the engine. */
export function validateLevel(level: LevelSpec): void {
  const flapIds = new Set<string>();
  for (const flap of level.flaps) {
    if (flapIds.has(flap.id)) throw new LevelError(`重复的牌 id: ${flap.id}`);
    flapIds.add(flap.id);
    if (flap.cycle.length < 2) throw new LevelError(`${flap.label} 的图案循环太少`);
    if (new Set(flap.cycle).size !== flap.cycle.length) {
      throw new LevelError(`${flap.label} 的循环里有重复图案`);
    }
    if (!flap.cycle.includes(flap.start)) {
      throw new LevelError(`${flap.label} 的起始图案不在循环里`);
    }
    const target = level.target[flap.id];
    if (target === undefined || !flap.cycle.includes(target)) {
      throw new LevelError(`${flap.label} 的目标图案不在循环里`);
    }
    if (!Number.isInteger(flap.travel) || flap.travel < 1) {
      throw new LevelError(`${flap.label} 的 travel 必须是正整数`);
    }
    if (!Number.isInteger(flap.waitSlots) || flap.waitSlots < 0) {
      throw new LevelError(`${flap.label} 的等待位数必须是非负整数`);
    }
  }
  const leverIds = new Set<string>();
  const driven = new Set<string>();
  for (const lever of level.levers) {
    if (leverIds.has(lever.id)) throw new LevelError(`重复的拨杆 id: ${lever.id}`);
    leverIds.add(lever.id);
    if (lever.flaps.length === 0) throw new LevelError(`${lever.label} 没有驱动任何牌`);
    for (const entry of lever.flaps) {
      if (!flapIds.has(entry.flapId)) {
        throw new LevelError(`${lever.label} 指向不存在的牌 ${entry.flapId}`);
      }
      if (driven.has(entry.flapId)) {
        throw new LevelError(`牌 ${entry.flapId} 被多根拨杆驱动`);
      }
      driven.add(entry.flapId);
      if (entry.travel !== undefined && (!Number.isInteger(entry.travel) || entry.travel < 1)) {
        throw new LevelError(`${lever.label} 对 ${entry.flapId} 的 travel 非法`);
      }
    }
  }
  for (const flap of level.flaps) {
    if (!driven.has(flap.id)) throw new LevelError(`${flap.label} 没有被任何拨杆驱动`);
  }
}

export function indexOf(flap: FlapSpec, symbol: SymbolId): number {
  const index = flap.cycle.indexOf(symbol);
  if (index < 0) throw new LevelError(`${flap.label} 的循环里没有 ${symbol}`);
  return index;
}

export function initialFlapState(flap: FlapSpec): FlapState {
  return {
    position: indexOf(flap, flap.start),
    active: null,
    queue: [],
  };
}

export function initialState(level: LevelSpec): GameState {
  validateLevel(level);
  const flaps: Record<string, FlapState> = {};
  for (const flap of level.flaps) flaps[flap.id] = initialFlapState(flap);
  const thrown: Record<string, boolean> = {};
  for (const lever of level.levers) thrown[lever.id] = false;
  return { tick: 0, flaps, thrown, won: false, winTick: null };
}

export function cloneState(state: GameState): GameState {
  const flaps: Record<string, FlapState> = {};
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

export function leverById(level: LevelSpec, leverId: string): LeverSpec {
  const lever = level.levers.find((candidate) => candidate.id === leverId);
  if (!lever) throw new LevelError(`未知拨杆: ${leverId}`);
  return lever;
}

export function flapById(level: LevelSpec, flapId: string): FlapSpec {
  const flap = level.flaps.find((candidate) => candidate.id === flapId);
  if (!flap) throw new LevelError(`未知牌: ${flapId}`);
  return flap;
}

function resolvedAction(
  level: LevelSpec,
  _lever: LeverSpec,
  entry: LeverFlapSpec,
  dir: Direction,
): LoadedAction {
  const flap = flapById(level, entry.flapId);
  const deliveredDir: Direction = entry.invertDirection ? (dir === 1 ? -1 : 1) : dir;
  return { dir: deliveredDir, pages: entry.travel ?? flap.travel };
}

function canAccept(flap: FlapState, spec: FlapSpec): boolean {
  if (flap.active === null) return true;
  return flap.queue.length < spec.waitSlots;
}

/**
 * Throws a lever during the registration phase.
 *
 * The throw is atomic across the lever's flaps: if ANY flap cannot take the
 * action, no flap on that lever receives it (and the lever counts as thrown for
 * this beat). This is the mechanical link rule: an action that never got a
 * waiting slot is not propagated to the other flap on the same lever.
 */
export function pullLever(
  state: GameState,
  level: LevelSpec,
  leverId: string,
  dir: Direction,
): { state: GameState; result: PullResult } {
  const lever = leverById(level, leverId);
  const base = {
    leverId: lever.id,
    leverLabel: lever.label,
    thrownDir: dir,
    arrivals: [] as Arrival[],
  };
  if (state.won) {
    return {
      state,
      result: { ...base, ok: false, reason: "这一关已经过关，拨杆已锁住。" },
    };
  }
  if (state.thrown[lever.id]) {
    return {
      state,
      result: { ...base, ok: false, reason: "这根拨杆本拍已经扳过了，要等下一拍。" },
    };
  }

  // Preflight every flap before mutating anything: the throw is atomic.
  for (const entry of lever.flaps) {
    const flap = state.flaps[entry.flapId];
    const spec = flapById(level, entry.flapId);
    if (!flap || !spec) throw new LevelError(`拨杆 ${lever.id} 的牌状态缺失`);
    if (!canAccept(flap, spec)) {
      const next = cloneState(state);
      next.thrown[lever.id] = true;
      return {
        state: next,
        result: {
          ...base,
          ok: false,
          reason: `${spec.label}的等待位已满（${flap.queue.length}/${spec.waitSlots}），整次动作被拒绝。`,
          blockedFlapId: spec.id,
          blockedFlapLabel: spec.label,
        },
      };
    }
  }

  const next = cloneState(state);
  next.thrown[lever.id] = true;
  const arrivals: Arrival[] = [];
  for (const entry of lever.flaps) {
    const flap = next.flaps[entry.flapId];
    if (!flap) throw new LevelError(`拨杆 ${lever.id} 的牌状态缺失`);
    const action = resolvedAction(level, lever, entry, dir);
    if (flap.active === null) {
      flap.active = { dir: action.dir, pages: action.pages, remaining: action.pages };
      arrivals.push({ flapId: entry.flapId, mode: "started", action });
    } else {
      flap.queue.push(action);
      arrivals.push({ flapId: entry.flapId, mode: "queued", action });
    }
  }

  return { state: next, result: { ...base, ok: true, arrivals } };
}

/**
 * Advances exactly one beat, in the documented phase order.
 * Returns a new state; the input state is never mutated.
 */
export function advanceBeat(
  state: GameState,
  level: LevelSpec,
): { state: GameState; report: TickReport } {
  const next = cloneState(state);
  next.tick += 1;
  for (const lever of level.levers) next.thrown[lever.id] = false;

  const moves: FlapMove[] = [];
  const finishes: FlapFinish[] = [];

  // Phase 1: all turning flaps flip one page, simultaneously.
  for (const spec of level.flaps) {
    const flap = next.flaps[spec.id];
    if (!flap) throw new LevelError(`缺少牌状态: ${spec.id}`);
    if (flap.active === null) continue;
    const from = flap.position;
    const to = (from + flap.active.dir + spec.cycle.length) % spec.cycle.length;
    flap.position = to;
    const remaining = flap.active.remaining - 1;
    flap.active = { ...flap.active, remaining };
    moves.push({ flapId: spec.id, from, to, dir: flap.active.dir, remainingAfter: remaining });

    // Phase 2: settle. A flap that reaches zero finishes here. A queued action
    // can be loaded immediately, but it does not move until the next beat.
    if (remaining === 0) {
      let startedQueued: LoadedAction | null = null;
      if (flap.queue.length > 0) {
        const action = flap.queue.shift();
        if (action) {
          flap.active = { dir: action.dir, pages: action.pages, remaining: action.pages };
          startedQueued = action;
        } else {
          flap.active = null;
        }
      } else {
        flap.active = null;
      }
      finishes.push({ flapId: spec.id, startedQueued });
    }
  }

  // Phase 3: judge. Every flap must be idle, at its target, with an empty wait
  // ring. A flap that just loaded a queued action is not idle and cannot win.
  const won = level.flaps.every((spec) => {
    const flap = next.flaps[spec.id];
    if (!flap) return false;
    const target = indexOf(spec, level.target[spec.id] as SymbolId);
    return flap.active === null && flap.queue.length === 0 && flap.position === target;
  });

  next.won = won;
  next.winTick = won ? next.tick : null;

  return { state: next, report: { tick: next.tick, moves, finishes, won } };
}

/** A stable, human-readable snapshot used by tests for replay comparisons. */
export function serializeState(level: LevelSpec, state: GameState): string {
  const flapParts = level.flaps.map((spec) => {
    const flap = state.flaps[spec.id];
    if (!flap) return `${spec.id}:missing`;
    const active = flap.active
      ? `${flap.active.dir}*${flap.active.pages}/${flap.active.remaining}`
      : "-";
    const queue = flap.queue.map((a) => `${a.dir}*${a.pages}`).join(",") || "-";
    return `${spec.id}@${flap.position}[${active}]({${queue}})`;
  });
  return `t=${state.tick}|won=${state.won ? state.winTick : "no"}|${flapParts.join("|")}`;
}

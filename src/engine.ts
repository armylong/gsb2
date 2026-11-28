// 纯规则层:板孔、托盘、杯子的几何与合法性判断,不依赖 DOM / Canvas。

export interface Hole {
  id: string;
  x: number;
  y: number;
}

export type TrayDir = 'h' | 'v';

export interface TrayDef {
  id: string;
  dir: TrayDir;
  /** 从托盘槽位索引(0 开始)到板孔 id 的映射 */
  slots: string[];
  /** 允许的最大抽出格数(偏移范围 0..maxOffset) */
  maxOffset: number;
  label: string;
}

/** 长杯朝向:along = 沿本托盘方向占两孔;cross = 垂直于本托盘占两孔 */
export type CupOrient = 'along' | 'cross';

export interface CupDef {
  id: string;
  color: string;
  length: 1 | 2;
  homeTray: string;
  /** 锚点槽位:杯子所在托盘的槽位索引(沿向时,长杯占 anchor 和 anchor+1) */
  anchor: number;
  orient: CupOrient;
  /** 目标:必须同时占住这些板孔 */
  goalHoles: string[];
}

export interface PuzzleDef {
  id: string;
  name: string;
  description: string;
  holes: Hole[];
  trays: TrayDef[];
  cups: CupDef[];
}

export interface GameState {
  /** trayId -> 当前抽出格数 */
  offsets: Record<string, number>;
  /** cupId -> 当前朝向 */
  orients: Record<string, CupOrient>;
}

export type Move =
  | { kind: 'slide'; trayId: string; to: number }
  | { kind: 'rotate'; cupId: string };

export interface Blocker {
  cupId: string;
  holeId: string;
  atStep: number;
}

export interface CheckResult {
  ok: boolean;
  reason?: string;
  blockers?: Blocker[];
}

export interface LegalSlide {
  trayId: string;
  from: number;
  to: number;
}

export interface Board {
  puzzle: PuzzleDef;
  holeById: Map<string, Hole>;
  trayById: Map<string, TrayDef>;
  cupById: Map<string, CupDef>;
}

export function createBoard(puzzle: PuzzleDef): Board {
  const holeById = new Map(puzzle.holes.map((h) => [h.id, h]));
  const trayById = new Map(puzzle.trays.map((t) => [t.id, t]));
  const cupById = new Map(puzzle.cups.map((c) => [c.id, c]));
  // 基础完整性检查
  for (const t of puzzle.trays) {
    for (const s of t.slots) {
      if (!holeById.has(s)) throw new Error(`托盘 ${t.id} 引用了不存在的孔 ${s}`);
    }
  }
  for (const c of puzzle.cups) {
    const t = trayById.get(c.homeTray);
    if (!t) throw new Error(`杯子 ${c.id} 的托盘不存在`);
    for (const g of c.goalHoles) {
      if (!holeById.has(g)) throw new Error(`杯子 ${c.id} 的目标孔 ${g} 不存在`);
    }
    if (c.length === 2 && c.orient === 'along' && c.anchor + 1 >= t.slots.length) {
      throw new Error(`长杯 ${c.id} 在沿向时超出托盘末端`);
    }
  }
  return { puzzle, holeById, trayById, cupById };
}

export function initialState(puzzle: PuzzleDef): GameState {
  const offsets: Record<string, number> = {};
  const orients: Record<string, CupOrient> = {};
  for (const t of puzzle.trays) offsets[t.id] = 0;
  for (const c of puzzle.cups) orients[c.id] = c.orient;
  return { offsets, orients };
}

export function cloneState(s: GameState): GameState {
  return { offsets: { ...s.offsets }, orients: { ...s.orients } };
}

/** 托盘在某偏移下,槽位 i 对应的板孔 id;越界返回 null */
export function slotHoleId(tray: TrayDef, offset: number, i: number): string | null {
  return tray.slots[i + offset] ?? null;
}

/** 杯子当前占据的板孔 id 列表(锚孔 + 第二孔,越界的孔给 null) */
export function cupHoleIds(
  board: Board,
  cup: CupDef,
  state: GameState,
): (string | null)[] {
  const tray = board.trayById.get(cup.homeTray)!;
  const off = state.offsets[cup.homeTray] ?? 0;
  const anchorHole = slotHoleId(tray, off, cup.anchor);
  if (cup.length === 1) return [anchorHole];

  const orient = state.orients[cup.id];
  if (orient === 'along') {
    return [anchorHole, slotHoleId(tray, off, cup.anchor + 1)];
  }
  // cross:在锚孔的两个垂直邻居中,选一个与锚孔相邻(曼哈顿距离 1)的板孔
  if (anchorHole == null) return [null, null];
  const anchor = board.holeById.get(anchorHole)!;
  const candidates =
    tray.dir === 'h'
      ? [
          { x: anchor.x, y: anchor.y - 1 },
          { x: anchor.x, y: anchor.y + 1 },
        ]
      : [
          { x: anchor.x - 1, y: anchor.y },
          { x: anchor.x + 1, y: anchor.y },
        ];
  let second: string | null = null;
  for (const c of candidates) {
    const hit = board.puzzle.holes.find((h) => h.x === c.x && h.y === c.y);
    if (hit) {
      second = hit.id;
      break;
    }
  }
  return [anchorHole, second];
}

/** 状态下每个板孔被哪只杯子占用(同一杯子占多孔会重复登记) */
export function occupancyMap(
  board: Board,
  state: GameState,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const cup of board.puzzle.cups) {
    for (const hid of cupHoleIds(board, cup, state)) {
      if (hid == null) continue;
      map.set(hid, cup.id);
    }
  }
  return map;
}

function assertOnBoard(board: Board, state: GameState): void {
  for (const cup of board.puzzle.cups) {
    const holes = cupHoleIds(board, cup, state);
    if (holes.some((h) => h == null)) {
      throw new Error(`杯子 ${cup.id} 有部分落在板外,状态不合法`);
    }
  }
}

/**
 * 逐格模拟托盘抽动。要求从当前偏移到目标偏移之间的每一个中间位置,
 * 本托盘上所有杯子的占孔都不与「其他托盘的杯子」冲突。
 * 只看最终画面会漏掉半路碰撞,所以这里必须逐步检查。
 */
export function checkSlide(
  board: Board,
  state: GameState,
  trayId: string,
  to: number,
): CheckResult {
  const tray = board.trayById.get(trayId);
  if (!tray) return { ok: false, reason: `托盘 ${trayId} 不存在` };
  const from = state.offsets[trayId] ?? 0;
  if (to < 0 || to > tray.maxOffset) {
    return { ok: false, reason: `超出托盘 ${tray.label} 的可抽范围(0..${tray.maxOffset})` };
  }
  if (to === from) return { ok: false, reason: '位置没有变化' };

  const dir = Math.sign(to - from);
  const ownCups = new Set(
    board.puzzle.cups.filter((c) => c.homeTray === trayId).map((c) => c.id),
  );

  for (let step = from + dir; step !== to + dir; step += dir) {
    const probe = cloneState(state);
    probe.offsets[trayId] = step;
    for (const cup of board.puzzle.cups) {
      if (!ownCups.has(cup.id)) continue;
      const holes = cupHoleIds(board, cup, probe);
      if (holes.some((h) => h == null)) {
        return {
          ok: false,
          reason: `托盘 ${tray.label} 抽到第 ${step} 格时,杯子 ${cup.id} 会被带出板外`,
        };
      }
    }
    const occ = occupancyMap(board, probe);
    const blockers: Blocker[] = [];
    for (const cup of board.puzzle.cups) {
      if (!ownCups.has(cup.id)) continue;
      for (const hid of cupHoleIds(board, cup, probe)) {
        if (hid == null) continue;
        const owner = occ.get(hid);
        if (owner && owner !== cup.id && !ownCups.has(owner)) {
          blockers.push({ cupId: owner, holeId: hid, atStep: step });
        }
      }
    }
    if (blockers.length > 0) {
      const names = [...new Set(blockers.map((b) => b.cupId))].join('、');
      return {
        ok: false,
        reason: `托盘 ${tray.label} 被杯子 ${names} 挡住(第 ${blockers[0].atStep} 格,孔 ${blockers[0].holeId})`,
        blockers,
      };
    }
  }
  return { ok: true };
}

/** 长杯转向检查:转向后的两个孔都必须在板上且没有别的杯子 */
export function checkRotate(
  board: Board,
  state: GameState,
  cupId: string,
): CheckResult {
  const cup = board.cupById.get(cupId);
  if (!cup) return { ok: false, reason: `杯子 ${cupId} 不存在` };
  if (cup.length !== 2) return { ok: false, reason: '单孔杯不能转向' };

  const next = cloneState(state);
  next.orients[cupId] = state.orients[cupId] === 'along' ? 'cross' : 'along';
  const holes = cupHoleIds(board, cup, next);
  if (holes.some((h) => h == null)) {
    return { ok: false, reason: `杯子 ${cup.id} 转向后会落到板外(没有可用的相邻孔)` };
  }
  const occ = occupancyMap(board, state);
  const blockers: Blocker[] = [];
  for (const hid of holes as string[]) {
    const owner = occ.get(hid);
    if (owner && owner !== cup.id) blockers.push({ cupId: owner, holeId: hid, atStep: 0 });
  }
  if (blockers.length > 0) {
    const names = [...new Set(blockers.map((b) => b.cupId))].join('、');
    return { ok: false, reason: `杯子 ${cup.id} 转向会撞到 ${names}`, blockers };
  }
  return { ok: true };
}

export function applyMove(state: GameState, move: Move): GameState {
  const next = cloneState(state);
  if (move.kind === 'slide') {
    next.offsets[move.trayId] = move.to;
  } else {
    const cur = next.orients[move.cupId];
    next.orients[move.cupId] = cur === 'along' ? 'cross' : 'along';
  }
  return next;
}

/** 枚举当前状态下所有合法动作(每个托盘只给相邻一格的抽动,搜索按步展开) */
export function legalMoves(board: Board, state: GameState): Move[] {
  const moves: Move[] = [];
  for (const tray of board.puzzle.trays) {
    const cur = state.offsets[tray.id] ?? 0;
    for (const to of [cur - 1, cur + 1]) {
      if (to < 0 || to > tray.maxOffset) continue;
      if (checkSlide(board, state, tray.id, to).ok) {
        moves.push({ kind: 'slide', trayId: tray.id, to });
      }
    }
  }
  for (const cup of board.puzzle.cups) {
    if (cup.length === 2 && checkRotate(board, state, cup.id).ok) {
      moves.push({ kind: 'rotate', cupId: cup.id });
    }
  }
  return moves;
}

export function legalSlideTargets(board: Board, state: GameState, trayId: string): LegalSlide[] {
  const tray = board.trayById.get(trayId)!;
  const cur = state.offsets[trayId] ?? 0;
  const out: LegalSlide[] = [];
  for (let to = 0; to <= tray.maxOffset; to++) {
    if (to !== cur && checkSlide(board, state, trayId, to).ok) {
      out.push({ trayId, from: cur, to });
    }
  }
  return out;
}

export function isGoal(board: Board, state: GameState): boolean {
  for (const cup of board.puzzle.cups) {
    const have = new Set(cupHoleIds(board, cup, state).filter((h): h is string => h != null));
    const want = new Set(cup.goalHoles);
    if (have.size !== want.size || [...want].some((g) => !have.has(g))) return false;
  }
  return true;
}

export function stateKey(state: GameState): string {
  const t = Object.entries(state.offsets)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  const c = Object.entries(state.orients)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  return `${t}|${c}`;
}

export interface SolveResult {
  solved: boolean;
  path: Move[];
  visited: number;
  truncated: boolean;
}

/** 按当前状态计算提示:BFS 找最短动作序列 */
export function solve(board: Board, start: GameState, maxNodes = 200000): SolveResult {
  const startKey = stateKey(start);
  const seen = new Set<string>([startKey]);
  const queue: { state: GameState; path: Move[] }[] = [{ state: start, path: [] }];
  let visited = 0;
  while (queue.length > 0) {
    const node = queue.shift()!;
    visited++;
    if (visited > maxNodes) {
      return { solved: false, path: [], visited, truncated: true };
    }
    if (isGoal(board, node.state)) {
      return { solved: true, path: node.path, visited, truncated: false };
    }
    for (const move of legalMoves(board, node.state)) {
      const next = applyMove(node.state, move);
      const key = stateKey(next);
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ state: next, path: [...node.path, move] });
    }
  }
  return { solved: false, path: [], visited, truncated: false };
}

export { assertOnBoard };

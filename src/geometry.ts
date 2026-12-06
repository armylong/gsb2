// ============================================================
// 几何与判定:坐标换算、旋转、挡块/压条判定
//
// 全页面统一判定规则(页面上也照此写明):
//   边与障碍刚好相接(间隙 = 0)不算侵入,允许;
//   只有实际进入(重叠量 > EPS = 0.01mm)才算侵入/压住。
// ============================================================

import type { Board, CornerId, Fixture, Hole, Placement, Rect, Table, Vec } from './model';

export const EPS = 0.01; // mm

const mod4 = (k: number) => ((k % 4) + 4) % 4;

/** 板件固有坐标下四个角的位置 */
export function cornerPos(b: Board, c: CornerId): Vec {
  switch (c) {
    case 'BL': return { x: 0, y: 0 };
    case 'BR': return { x: b.width, y: 0 };
    case 'TR': return { x: b.width, y: b.height };
    case 'TL': return { x: 0, y: b.height };
  }
}

/**
 * 基准角相对坐标 <-> 板件固有坐标。
 * 基准角相对坐标 = 从基准角出发、沿两条板边向板内量取的距离 (u, v)。
 * 该变换是自己的逆变换。
 */
export function datumToCanonical(p: Vec, datum: CornerId, b: Board): Vec {
  switch (datum) {
    case 'BL': return { x: p.x, y: p.y };
    case 'BR': return { x: b.width - p.x, y: p.y };
    case 'TR': return { x: b.width - p.x, y: b.height - p.y };
    case 'TL': return { x: p.x, y: b.height - p.y };
  }
}
export const canonicalToDatum = datumToCanonical;

/** 向量逆时针旋转 k×90° */
export function rot90(v: Vec, k: number): Vec {
  switch (mod4(k)) {
    case 0: return { x: v.x, y: v.y };
    case 1: return { x: -v.y, y: v.x };
    case 2: return { x: -v.x, y: -v.y };
    default: return { x: v.y, y: -v.x };
  }
}

/** 定位角在台面上的基准点(含向内偏移) */
export function anchorBase(t: Table, anchor: CornerId, ox: number, oy: number): Vec {
  switch (anchor) {
    case 'BL': return { x: ox, y: oy };
    case 'BR': return { x: t.width - ox, y: oy };
    case 'TR': return { x: t.width - ox, y: t.height - oy };
    case 'TL': return { x: ox, y: t.height - oy };
  }
}

/** 板件固有坐标 -> 台面坐标(按给定摆法) */
export function canonicalToTable(p: Vec, pl: Placement, b: Board, t: Table): Vec {
  const d = cornerPos(b, pl.datum);
  const rel = { x: p.x - d.x, y: p.y - d.y };
  const r = rot90(rel, pl.rotation);
  const base = anchorBase(t, pl.anchor, pl.offsetX, pl.offsetY);
  return { x: base.x + r.x, y: base.y + r.y };
}

/** 台面坐标 -> 板件固有坐标(给定摆法的逆变换) */
export function tableToCanonical(p: Vec, pl: Placement, b: Board, t: Table): Vec {
  const base = anchorBase(t, pl.anchor, pl.offsetX, pl.offsetY);
  const v = { x: p.x - base.x, y: p.y - base.y };
  const un = rot90(v, -pl.rotation);
  const d = cornerPos(b, pl.datum);
  return { x: un.x + d.x, y: un.y + d.y };
}

/** 板在台面上的外接矩形(旋转为 90° 整数倍,故外接矩形精确) */
export function boardRectOnTable(pl: Placement, b: Board, t: Table): Rect {
  const cs = (['BL', 'BR', 'TR', 'TL'] as CornerId[]).map((c) =>
    canonicalToTable(cornerPos(b, c), pl, b, t),
  );
  const xs = cs.map((p) => p.x);
  const ys = cs.map((p) => p.y);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  return { x: x0, y: y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 };
}

/** 矩形侵入判定:两方向重叠量都 > EPS 才算侵入;刚好相接(重叠=0)允许 */
export function rectsIntrude(a: Rect, b: Rect): boolean {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ox > EPS && oy > EPS;
}

/** 点落入矩形判定:严格在内部(离边 > EPS)才算;正好落在边上不算 */
export function pointInRect(p: Vec, r: Rect): boolean {
  return p.x > r.x + EPS && p.x < r.x + r.w - EPS && p.y > r.y + EPS && p.y < r.y + r.h - EPS;
}

export interface HoleEval {
  hole: Hole;
  /** 基准角相对坐标(板件坐标系读数) */
  local: Vec;
  /** 台面坐标 */
  table: Vec;
  /** 压住该孔的压条名 */
  underClamps: string[];
}

export interface PlacementEval {
  boardRect: Rect;
  outOfTable: boolean;
  stopHits: string[];
  /** 板是否排得下(不出界且不侵入挡块) */
  fits: boolean;
  holes: HoleEval[];
  /** 孔是否可操作:板排得下且孔不在任何压条下 */
  operable: (h: HoleEval) => boolean;
}

export function evalPlacement(
  pl: Placement,
  b: Board,
  t: Table,
  fx: Fixture,
): PlacementEval {
  const boardRect = boardRectOnTable(pl, b, t);
  const outOfTable =
    boardRect.x < -EPS ||
    boardRect.y < -EPS ||
    boardRect.x + boardRect.w > t.width + EPS ||
    boardRect.y + boardRect.h > t.height + EPS;
  const stopHits = fx.stops.filter((s) => rectsIntrude(boardRect, s)).map((s) => s.name);
  const fits = !outOfTable && stopHits.length === 0;
  const holes: HoleEval[] = b.holes.map((hole) => {
    const table = canonicalToTable({ x: hole.x, y: hole.y }, pl, b, t);
    const local = canonicalToDatum({ x: hole.x, y: hole.y }, pl.datum, b);
    const underClamps = fx.clamps.filter((c) => pointInRect(table, c)).map((c) => c.name);
    return { hole, local, table, underClamps };
  });
  return {
    boardRect,
    outOfTable,
    stopHits,
    fits,
    holes,
    operable: (h) => fits && h.underClamps.length === 0,
  };
}

// ---------------- 测量点核对 ----------------

export type MeasureVerdict =
  | { kind: 'exact'; holeIds: string[] } // 正好落在孔上
  | { kind: 'within'; holeIds: string[] } // 在容差内(可同时命中多个孔)
  | { kind: 'inside-no-match' } // 在板内但对不上任何孔
  | { kind: 'outside' }; // 在板外

export interface MeasureResult {
  table: Vec;
  canonical: Vec;
  local: Vec;
  insideBoard: boolean;
  verdict: MeasureVerdict;
  /** 每个孔的距离,供界面展开核对 */
  distances: { id: string; d: number }[];
}

export function evalMeasure(
  table: Vec,
  tol: number,
  pl: Placement,
  b: Board,
  t: Table,
): MeasureResult {
  const canonical = tableToCanonical(table, pl, b, t);
  const local = canonicalToDatum(canonical, pl.datum, b);
  const insideBoard =
    canonical.x >= -EPS && canonical.x <= b.width + EPS &&
    canonical.y >= -EPS && canonical.y <= b.height + EPS;
  const distances = b.holes
    .map((h) => ({ id: h.id, d: Math.hypot(canonical.x - h.x, canonical.y - h.y) }))
    .sort((p, q) => p.d - q.d);
  const exact = distances.filter((e) => e.d <= EPS).map((e) => e.id);
  const within = distances.filter((e) => e.d <= tol + EPS).map((e) => e.id);
  let verdict: MeasureVerdict;
  if (exact.length > 0) verdict = { kind: 'exact', holeIds: exact };
  else if (within.length > 0) verdict = { kind: 'within', holeIds: within };
  else if (insideBoard) verdict = { kind: 'inside-no-match' };
  else verdict = { kind: 'outside' };
  return { table, canonical, local, insideBoard, verdict, distances };
}

// ---------------- 摆法比较 ----------------

export interface HoleCompare {
  id: string;
  tableA: Vec;
  tableB: Vec;
  moved: boolean;
  dist: number;
  operableA: boolean;
  operableB: boolean;
  operableChanged: boolean;
}

export function comparePlacements(
  a: Placement,
  b: Placement,
  board: Board,
  t: Table,
  fx: Fixture,
): HoleCompare[] {
  const ea = evalPlacement(a, board, t, fx);
  const eb = evalPlacement(b, board, t, fx);
  return board.holes.map((h) => {
    const ha = ea.holes.find((x) => x.hole.id === h.id)!;
    const hb = eb.holes.find((x) => x.hole.id === h.id)!;
    const dist = Math.hypot(ha.table.x - hb.table.x, ha.table.y - hb.table.y);
    const operableA = ea.operable(ha);
    const operableB = eb.operable(hb);
    return {
      id: h.id,
      tableA: ha.table,
      tableB: hb.table,
      moved: dist > EPS,
      dist,
      operableA,
      operableB,
      operableChanged: operableA !== operableB,
    };
  });
}

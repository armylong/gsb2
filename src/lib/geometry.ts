/**
 * 圆上区间（方位角 0–360°）的纯函数集合。
 * 约定：方位角 0° 在正上方（北），顺时针递增；所有角度统一用度数。
 * 一段弧用 { start, span } 表示，start 为起点角度 [0,360)，
 * span 为沿顺时针方向扫过的角度 (0,360]，因此可以自然跨过 0° 线。
 */

export interface Arc {
  start: number;
  span: number;
}

/** 线性区间（不跨 0° 的半开区间 [lo, hi)），内部计算用 */
interface Interval {
  lo: number;
  hi: number;
}

export const EPS = 1e-9;
export const FULL_CIRCLE = 360;
export const MIN_SPAN = 0.5;
/** 允许真正的整圈（内置“全部遮住”示例需要）；整圈时两个端点重合 */
export const MAX_SPAN = 360;

/** 把任意角度规整到 [0, 360) */
export function norm(deg: number): number {
  const r = deg % FULL_CIRCLE;
  return r < 0 ? r + FULL_CIRCLE : r;
}

export function clampSpan(span: number): number {
  if (!Number.isFinite(span)) return MIN_SPAN;
  return Math.min(MAX_SPAN, Math.max(MIN_SPAN, span));
}

/** 弧的终点（顺时针扫过 span 后的角度） */
export function arcEnd(arc: Arc): number {
  return norm(arc.start + arc.span);
}

export function makeArc(start: number, span: number): Arc {
  return { start: norm(start), span: clampSpan(span) };
}

/** 从 from 顺时针走到 to 的有向差，结果在 [0,360) */
export function clockwiseDelta(from: number, to: number): number {
  return norm(to - from);
}

/** 圆上两点的最短角距离，结果在 [0,180] */
export function angularDistance(a: number, b: number): number {
  const d = Math.abs(norm(a - b));
  return d > 180 ? FULL_CIRCLE - d : d;
}

/** 弧切成不跨 0° 的线性区间（1 段或 2 段） */
function arcToIntervals(arc: Arc): Interval[] {
  const start = norm(arc.start);
  const span = Math.min(FULL_CIRCLE, Math.max(0, arc.span));
  const end = start + span;
  if (span >= FULL_CIRCLE - EPS) return [{ lo: 0, hi: FULL_CIRCLE }];
  if (end <= FULL_CIRCLE + EPS) return [{ lo: start, hi: Math.min(FULL_CIRCLE, end) }];
  return [
    { lo: start, hi: FULL_CIRCLE },
    { lo: 0, hi: end - FULL_CIRCLE },
  ];
}

function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = intervals
    .filter((iv) => iv.hi - iv.lo > EPS)
    .sort((a, b) => a.lo - b.lo);
  const out: Interval[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv.lo <= last.hi + EPS) {
      last.hi = Math.max(last.hi, iv.hi);
    } else {
      out.push({ ...iv });
    }
  }
  return out;
}

/** 从一组线性区间里挖掉 blocker 覆盖的部分 */
function subtractBlocker(intervals: Interval[], blocker: Interval): Interval[] {
  const out: Interval[] = [];
  for (const iv of intervals) {
    if (blocker.hi <= iv.lo + EPS || blocker.lo >= iv.hi - EPS) {
      out.push(iv);
      continue;
    }
    if (blocker.lo > iv.lo + EPS) out.push({ lo: iv.lo, hi: Math.min(iv.hi, blocker.lo) });
    if (blocker.hi < iv.hi - EPS) out.push({ lo: Math.max(iv.lo, blocker.hi), hi: iv.hi });
  }
  return out.filter((iv) => iv.hi - iv.lo > EPS);
}

/** 多段弧的并集（自动合并相接/重叠），返回线性区间 */
function unionIntervals(arcs: Arc[]): Interval[] {
  return mergeIntervals(arcs.flatMap(arcToIntervals));
}

/** 线性区间重新包回圆上的弧（区间相接于 0° 时合并为一段跨 0° 的弧） */
function wrapIntervals(intervals: Interval[]): Arc[] {
  const merged = mergeIntervals(intervals);
  if (merged.length === 0) return [];
  const first = merged[0];
  const last = merged[merged.length - 1];
  if (
    merged.length > 1 &&
    first.lo <= EPS &&
    last.hi >= FULL_CIRCLE - EPS
  ) {
    const span = FULL_CIRCLE - last.lo + first.hi;
    const rest = merged.slice(1, -1).map((iv) => ({ start: iv.lo, span: iv.hi - iv.lo }));
    return [{ start: norm(last.lo), span: Math.min(FULL_CIRCLE, span) }, ...rest];
  }
  return merged.map((iv) => ({ start: norm(iv.lo), span: iv.hi - iv.lo }));
}

/** 多段弧取并集，结果为互不重叠的弧列表 */
export function unionArcs(arcs: Arc[]): Arc[] {
  return wrapIntervals(unionIntervals(arcs));
}

/** 多段弧取交集，结果为互不重叠的弧列表 */
export function intersectArcs(a: Arc[], b: Arc[]): Arc[] {
  const ia = unionIntervals(a);
  const ib = unionIntervals(b);
  const out: Interval[] = [];
  for (const x of ia) {
    for (const y of ib) {
      const lo = Math.max(x.lo, y.lo);
      const hi = Math.min(x.hi, y.hi);
      if (hi - lo > EPS) out.push({ lo, hi });
    }
  }
  return wrapIntervals(out);
}

/**
 * 从候选区间 candidates 中扣除全部遮挡 occlusions，
 * 返回剩下的每一段可见天空（互不重叠、已合并）。
 */
export function subtractOcclusions(candidates: Arc[], occlusions: Arc[]): Arc[] {
  let remaining = unionIntervals(candidates);
  for (const blocker of unionIntervals(occlusions)) {
    remaining = subtractBlocker(remaining, blocker);
  }
  return wrapIntervals(remaining);
}

/** 拖动起点手柄：保持终点不变，起点改到 angle */
export function withMovedStart(arc: Arc, angle: number): Arc {
  const end = arcEnd(arc);
  return makeArc(angle, clockwiseDelta(angle, end));
}

/** 拖动终点手柄：保持起点不变，终点改到 angle */
export function withMovedEnd(arc: Arc, angle: number): Arc {
  return makeArc(arc.start, clockwiseDelta(arc.start, angle));
}

/** 整体平移一段弧（保持跨度） */
export function shiftArc(arc: Arc, deltaDeg: number): Arc {
  return makeArc(arc.start + deltaDeg, arc.span);
}

/** 比较两组弧在几何上是否相同（忽略顺序与 0° 切分方式） */
export function arcsEqualSet(a: Arc[], b: Arc[], tol = 0.05): boolean {
  const ia = unionIntervals(a);
  const ib = unionIntervals(b);
  if (ia.length !== ib.length) return false;
  return ia.every((iv, i) => Math.abs(iv.lo - ib[i].lo) <= tol && Math.abs(iv.hi - ib[i].hi) <= tol);
}

/** 显示用角度：保留一位小数，去掉多余的 .0 */
export function fmtDeg(deg: number): string {
  const rounded = Math.round(norm(deg) * 10) / 10;
  return `${rounded}°`;
}

/** 跨度显示：满圈时特别标注 */
export function fmtSpan(span: number): string {
  const rounded = Math.round(span * 10) / 10;
  return span >= FULL_CIRCLE - 0.05 ? `360°（整圈）` : `${rounded}°`;
}

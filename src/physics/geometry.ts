// 纯几何工具：坐标变换、线段相交、吸附等。全部为无副作用纯函数。
import type { FrameSpec, Vec } from './types';

export const deg2rad = (d: number): number => (d * Math.PI) / 180;
export const rad2deg = (r: number): number => (r * 180) / Math.PI;

export function vec(x: number, y: number): Vec {
  return { x, y };
}
export function add(a: Vec, b: Vec): Vec {
  return { x: a.x + b.x, y: a.y + b.y };
}
export function sub(a: Vec, b: Vec): Vec {
  return { x: a.x - b.x, y: a.y - b.y };
}
export function scale(a: Vec, k: number): Vec {
  return { x: a.x * k, y: a.y * k };
}
export function dot(a: Vec, b: Vec): number {
  return a.x * b.x + a.y * b.y;
}
/** 二维叉积（代数 z 分量，坐标系 x 右 y 下，符号约定在同一坐标系内自洽）。 */
export function cross(a: Vec, b: Vec): number {
  return a.x * b.y - a.y * b.x;
}
export function length(a: Vec): number {
  return Math.hypot(a.x, a.y);
}
export function distance(a: Vec, b: Vec): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
export function normalize(a: Vec): Vec {
  const d = length(a);
  return d < 1e-12 ? { x: 0, y: 0 } : { x: a.x / d, y: a.y / d };
}
export function lerp(a: Vec, b: Vec, t: number): Vec {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}
/** 绕原点旋转；角度为度，正角在 y 向下的屏幕坐标系中为顺时针。 */
export function rotateDeg(p: Vec, angleDeg: number): Vec {
  const c = Math.cos(deg2rad(angleDeg));
  const s = Math.sin(deg2rad(angleDeg));
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

/** 框体局部坐标 -> 世界坐标。 */
export function frameToWorld(f: FrameSpec, local: Vec): Vec {
  const r = rotateDeg(local, f.angleDeg);
  return { x: f.center.x + r.x, y: f.center.y + r.y };
}
/** 世界坐标 -> 框体局部坐标（用于拖动重心时反算偏移）。 */
export function worldToFrameLocal(f: FrameSpec, world: Vec): Vec {
  const d = sub(world, f.center);
  return rotateDeg(d, -f.angleDeg);
}

/** 两个背面接线点的框体局部坐标（左 L / 右 R）。 */
export function anchorLocals(f: FrameSpec): Record<'L' | 'R', Vec> {
  return {
    L: { x: -f.width / 2 + f.anchorInsetX, y: -f.height / 2 + f.anchorInsetTop },
    R: { x: f.width / 2 - f.anchorInsetX, y: -f.height / 2 + f.anchorInsetTop },
  };
}

export function anchorWorlds(f: FrameSpec): Record<'L' | 'R', Vec> {
  const loc = anchorLocals(f);
  return { L: frameToWorld(f, loc.L), R: frameToWorld(f, loc.R) };
}

/** 重心世界坐标。 */
export function comWorld(f: FrameSpec): Vec {
  return frameToWorld(f, f.comOffset);
}

/** 框体四角（世界坐标），按顺时针顺序。 */
export function frameCorners(f: FrameSpec): Vec[] {
  const hw = f.width / 2;
  const hh = f.height / 2;
  return [
    frameToWorld(f, { x: -hw, y: -hh }),
    frameToWorld(f, { x: hw, y: -hh }),
    frameToWorld(f, { x: hw, y: hh }),
    frameToWorld(f, { x: -hw, y: hh }),
  ];
}

export interface SegmentHit {
  /** 严格相交（不含共享端点）。 */
  proper: boolean;
  /** 任意相交（含端点相接 / 共线重叠）。 */
  any: boolean;
  point: Vec | null;
}

function orient(a: Vec, b: Vec, c: Vec): number {
  return cross(sub(b, a), sub(c, a));
}

/** 线段 p1p2 与 p3p4 的相交判定（标准叉积法，y 向下不影响判定）。 */
export function segmentIntersection(p1: Vec, p2: Vec, p3: Vec, p4: Vec): SegmentHit {
  const d1 = orient(p3, p4, p1);
  const d2 = orient(p3, p4, p2);
  const d3 = orient(p1, p2, p3);
  const d4 = orient(p1, p2, p4);
  const eps = 1e-9;
  const proper =
    ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
    ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
  if (proper) {
    // 参数法求交点
    const r = sub(p2, p1);
    const s = sub(p4, p3);
    const denom = cross(r, s);
    const t = cross(sub(p3, p1), s) / denom;
    return { proper: true, any: true, point: add(p1, scale(r, t)) };
  }
  // 端点落在另一线段上
  const onSegment = (p: Vec, a: Vec, b: Vec): boolean =>
    Math.abs(orient(a, b, p)) <= eps &&
    p.x >= Math.min(a.x, b.x) - eps &&
    p.x <= Math.max(a.x, b.x) + eps &&
    p.y >= Math.min(a.y, b.y) - eps &&
    p.y <= Math.max(a.y, b.y) + eps;
  const endpoints: Array<[Vec, Vec, Vec]> = [
    [p1, p3, p4],
    [p2, p3, p4],
    [p3, p1, p2],
    [p4, p1, p2],
  ];
  for (const [p, a, b] of endpoints) {
    if (onSegment(p, a, b)) return { proper: false, any: true, point: p };
  }
  return { proper: false, any: false, point: null };
}

/** 把数值吸附到 step 的整数倍；shift 按住时不吸附。 */
export function snap(v: number, step: number, enabled: boolean): number {
  if (!enabled) return Math.round(v * 100) / 100;
  return Math.round(v / step) * step;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** 格式化读数：保留 digits 位小数，去掉多余的 0。 */
export function fmt(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return v.toFixed(digits);
}

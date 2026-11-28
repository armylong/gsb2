import type {
  BlockInfo,
  FlowField,
  PathLine,
  ProbeReading,
  StopCode,
  StopInfo,
  TraceResult,
  TraceSettings,
  Vec2,
} from './types';
import { DEFAULT_TRACE } from './types';
import {
  add,
  angleOf,
  clamp,
  distance,
  dot,
  length,
  rectContains,
  scale,
  sub,
  unit,
} from './vec';

const TWO_PI = Math.PI * 2;

export const STOP_LABELS: Record<StopCode, string> = {
  'closed-loop': '闭合',
  'out-of-frame': '离开画面',
  'zero-flow': '无流速',
  'vortex-core': '旋涡中心',
  'solid-area': '静止圆区',
  'confluence-core': '汇入核心',
  'low-speed': '低速区',
  'max-length': '长度上限',
  'start-blocked': '起点无流速',
  'near-return': '绕回起点',
  'orbital-loop': '进入闭合轨道',
  'probe-limit': '步数上限',
};

/** Perpendicular distance from point p to segment a-b. */
export function distancePointSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub(b, a);
  const ap = sub(p, a);
  const denom = dot(ab, ab);
  if (denom < 1e-18) return distance(p, a);
  const t = clamp(dot(ap, ab) / denom, 0, 1);
  return distance(p, add(a, scale(ab, t)));
}

/** Unit velocity direction, or null when the field is below the stop speed. */
function flowDir(
  field: FlowField,
  p: Vec2,
  sign: 1 | -1,
  settings: TraceSettings,
): Vec2 | null {
  const v = field.sample(p);
  if (length(v) < settings.stopSpeed) return null;
  const u = unit(v);
  return { x: u.x * sign, y: u.y * sign };
}

type StepOutcome =
  | { kind: 'moved'; p: Vec2 }
  | { kind: 'zero'; p: Vec2 }
  | { kind: 'outside'; p: Vec2 }
  | { kind: 'blocked'; p: Vec2; block: BlockInfo; crossing: Vec2 };

/** Clip segment a->b against the scene frame; returns the exit point. */
function clipToFrame(field: FlowField, a: Vec2, b: Vec2): Vec2 | null {
  if (rectContains(field.extent, b)) return b;
  const d = sub(b, a);
  const ext = field.extent;
  let t = 1;
  if (d.x > 1e-12) t = Math.min(t, (ext.x1 - a.x) / d.x);
  if (d.x < -1e-12) t = Math.min(t, (ext.x0 - a.x) / d.x);
  if (d.y > 1e-12) t = Math.min(t, (ext.y1 - a.y) / d.y);
  if (d.y < -1e-12) t = Math.min(t, (ext.y0 - a.y) / d.y);
  if (!Number.isFinite(t) || t <= 0) return null;
  return { x: a.x + d.x * t, y: a.y + d.y * t };
}

/** First point along a->b that sits inside a block (binary search). */
function blockCrossing(field: FlowField, a: Vec2, b: Vec2): Vec2 {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    const q = { x: a.x + (b.x - a.x) * mid, y: a.y + (b.y - a.y) * mid };
    if (field.block(q)) hi = mid;
    else lo = mid;
  }
  return { x: a.x + (b.x - a.x) * lo, y: a.y + (b.y - a.y) * lo };
}

/**
 * RK4 step on the *unit* velocity field, so each step advances a fixed arc
 * length regardless of local speed. Boundary and block crossings are detected
 * and clipped rather than skipped.
 */
function advance(
  field: FlowField,
  p: Vec2,
  sign: 1 | -1,
  settings: TraceSettings,
): StepOutcome {
  const h = settings.step;
  const stage = (q: Vec2): Vec2 | null => flowDir(field, q, sign, settings);

  const k1 = stage(p);
  if (!k1) return { kind: 'zero', p };

  const q2 = { x: p.x + k1.x * h * 0.5, y: p.y + k1.y * h * 0.5 };
  const k2 = stage(q2);
  if (!k2) return { kind: 'zero', p: q2 };

  const q3 = { x: p.x + k2.x * h * 0.5, y: p.y + k2.y * h * 0.5 };
  const k3 = stage(q3);
  if (!k3) return { kind: 'zero', p: q3 };

  const q4 = { x: p.x + k3.x * h, y: p.y + k3.y * h };
  const k4 = stage(q4);
  if (!k4) return { kind: 'zero', p: q4 };

  const np: Vec2 = {
    x: p.x + (h / 6) * (k1.x + 2 * k2.x + 2 * k3.x + k4.x),
    y: p.y + (h / 6) * (k1.y + 2 * k2.y + 2 * k3.y + k4.y),
  };

  if (!rectContains(field.extent, np)) {
    const exit = clipToFrame(field, p, np);
    return { kind: 'outside', p: exit ?? p };
  }

  const block = field.block(np);
  if (block) {
    const crossing = blockCrossing(field, p, np);
    const stopPoint =
      distance(crossing, p) > 1e-9
        ? { x: crossing.x + (p.x - crossing.x) * 1e-4, y: crossing.y + (p.y - crossing.y) * 1e-4 }
        : p;
    return { kind: 'blocked', p: stopPoint, block, crossing };
  }

  return { kind: 'moved', p: np };
}

function wrappedAngle(a: number, b: number): number {
  let d = b - a;
  while (d > Math.PI) d -= TWO_PI;
  while (d < -Math.PI) d += TWO_PI;
  return d;
}

function startStop(field: FlowField, p: Vec2, settings: TraceSettings): StopInfo | null {
  const block = field.block(p);
  if (block) {
    return {
      code: 'start-blocked',
      label: '起点无流速',
      message:
        block.code === 'vortex-core'
          ? `接近旋涡中心: ${block.reason}。起点就在静止眼里, 没有方向可以出发。`
          : `位于${block.label}: ${block.reason}。起点就在无流速区里, 没有方向可以出发。`,
      at: p,
    };
  }
  const speed = length(field.sample(p));
  if (speed < settings.stopSpeed) {
    return {
      code: 'start-blocked',
      label: '起点无流速',
      message: `起点速度 ${speed.toFixed(2)} 场景单位/秒, 低于追踪阈值 ${settings.stopSpeed.toFixed(2)}, 无法出发。`,
      at: p,
      detail: { speed },
    };
  }
  return null;
}

function zeroStop(field: FlowField, at: Vec2, settings: TraceSettings): StopInfo {
  // If the failing stage point is inside a no-flow block, that is the real
  // reason; the speed threshold merely fired first.
  const block = field.block(at);
  if (block) return blockedStop(at, block);
  const speed = length(field.sample(at));
  const lm = field.landmark;
  if (lm.kind === 'inlets' && distance(at, lm.center) < lm.radius * 2.2) {
    return {
      code: 'confluence-core',
      label: '汇入核心',
      message: `接近汇入核心: 距汇入点 ${distance(at, lm.center).toFixed(1)} 单位处速度只剩 ${speed.toFixed(2)}, 低于追踪阈值 ${settings.stopSpeed.toFixed(2)}。两条支流在这里合拢后趋近静止, 流线失去方向, 停在核心外缘。`,
      at,
      detail: { speed, radius: distance(at, lm.center) },
    };
  }
  if (lm.kind === 'vortex' && distance(at, lm.center) < lm.radius * 3) {
    return {
      code: 'vortex-core',
      label: '旋涡中心',
      message: `接近旋涡中心: 距中心 ${distance(at, lm.center).toFixed(1)} 单位处速度只剩 ${speed.toFixed(2)}, 低于追踪阈值 ${settings.stopSpeed.toFixed(2)}。越靠近中心水越接近静止, 流线失去方向, 所以停在这里。`,
      at,
      detail: { speed, radius: distance(at, lm.center) },
    };
  }
  if (lm.kind === 'solid' && distance(at, lm.center) < lm.radius * 1.6) {
    return {
      code: 'solid-area',
      label: '静止圆区',
      message: `贴近静止圆区: 距圆心 ${distance(at, lm.center).toFixed(1)} 单位处速度降到 ${speed.toFixed(2)}, 低于追踪阈值, 流线在圆区边缘停下。`,
      at,
      detail: { speed, radius: distance(at, lm.center) },
    };
  }
  return {
    code: 'low-speed',
    label: '低速区',
    message: `进入无流速区域: 此处速度 ${speed.toFixed(2)} 场景单位/秒, 低于追踪阈值 ${settings.stopSpeed.toFixed(2)}, 流线停下。`,
    at,
    detail: { speed },
  };
}

function blockedStop(at: Vec2, block: BlockInfo): StopInfo {
  const isVortex = block.code === 'vortex-core';
  return {
    code: isVortex ? 'vortex-core' : block.code,
    label: block.label,
    message: isVortex
      ? `接近旋涡中心: ${block.reason}。流线进入中心眼边缘后失去方向, 只能停下。`
      : `进入${block.label}: ${block.reason}。流线不能穿过, 停在边界外侧。`,
    at,
  };
}

function outsideStop(field: FlowField, at: Vec2): StopInfo {
  return {
    code: 'out-of-frame',
    label: '离开画面',
    message: `路径在场景坐标 (${at.x.toFixed(1)}, ${at.y.toFixed(1)}) 离开画面边界, 停在边界处。`,
    at,
  };
}

/**
 * Spatial hash of visited points, used to detect a path folding back onto its
 * own route. A revisit more than one min-loop arc length later with a
 * consistent heading means the path has entered a closed orbit, so we stop
 * after one lap instead of exhausting the length budget.
 */
class RecurrenceGrid {
  private cells = new Map<string, Array<{ p: Vec2; arc: number; idx: number }>>();
  private cell: number;
  constructor(cell: number) {
    this.cell = cell;
  }
  private key(ix: number, iy: number): string {
    return `${ix},${iy}`;
  }
  insert(p: Vec2, arc: number, idx: number): void {
    const ix = Math.floor(p.x / this.cell);
    const iy = Math.floor(p.y / this.cell);
    const k = this.key(ix, iy);
    const arr = this.cells.get(k);
    if (arr) arr.push({ p, arc, idx });
    else this.cells.set(k, [{ p, arc, idx }]);
  }
  find(p: Vec2, arc: number, idx: number, tolerance: number, minArc: number): { p: Vec2; idx: number } | null {
    const ix = Math.floor(p.x / this.cell);
    const iy = Math.floor(p.y / this.cell);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const arr = this.cells.get(this.key(ix + dx, iy + dy));
        if (!arr) continue;
        for (const q of arr) {
          if (q.idx >= idx - 2) continue;
          if (arc - q.arc < minArc) continue;
          if (distance(p, q.p) > tolerance) continue;
          return q;
        }
      }
    }
    return null;
  }
}

interface RawTrace extends Omit<PathLine, 'direction'> {}

function traceCore(
  field: FlowField,
  start: Vec2,
  sign: 1 | -1,
  settings: TraceSettings,
): RawTrace {
  const blockedAtStart = startStop(field, start, settings);
  if (blockedAtStart) {
    return { points: [start], arcs: [0], length: 0, turning: 0, steps: 0, stop: blockedAtStart, closed: false };
  }

  const points: Vec2[] = [start];
  const arcs: number[] = [0];
  let arc = 0;
  let turning = 0;
  let steps = 0;
  let prevDir: Vec2 | null = null;
  const startDir = flowDir(field, start, sign, settings)!;
  const tolerance = settings.closureTolerance;
  const grid = new RecurrenceGrid(Math.max(tolerance, 0.25));
  grid.insert(start, 0, 0);

  for (let i = 0; i < 200000; i += 1) {
    const p = points[points.length - 1]!;
    const outcome = advance(field, p, sign, settings);

    if (outcome.kind === 'zero') {
      if (distance(outcome.p, p) > 1e-9) {
        points.push(outcome.p);
        arc += distance(outcome.p, p);
        arcs.push(arc);
      }
      return { points, arcs, length: arc, turning, steps, stop: zeroStop(field, outcome.p, settings), closed: false };
    }
    if (outcome.kind === 'outside') {
      if (distance(outcome.p, p) > 1e-9) {
        points.push(outcome.p);
        arc += distance(outcome.p, p);
        arcs.push(arc);
      }
      return { points, arcs, length: arc, turning, steps, stop: outsideStop(field, outcome.p), closed: false };
    }
    if (outcome.kind === 'blocked') {
      if (distance(outcome.p, p) > 1e-9) {
        points.push(outcome.p);
        arc += distance(outcome.p, p);
        arcs.push(arc);
      }
      return { points, arcs, length: arc, turning, steps, stop: blockedStop(outcome.crossing, outcome.block), closed: false };
    }

    const np = outcome.p;
    const stepLen = distance(p, np);
    if (stepLen < 1e-9) {
      return { points, arcs, length: arc, turning, steps, stop: zeroStop(field, p, settings), closed: false };
    }

    const dir = flowDir(field, np, sign, settings);
    if (!dir) {
      return { points, arcs, length: arc, turning, steps, stop: zeroStop(field, np, settings), closed: false };
    }
    if (prevDir) turning += Math.abs(wrappedAngle(angleOf(prevDir), angleOf(dir)));
    prevDir = dir;

    const closesOnStart =
      arc + stepLen >= settings.minLoopLength &&
      distancePointSegment(start, p, np) <= tolerance * 1.5 &&
      dot(unit(dir), unit(startDir)) > 0.25;

    points.push(np);
    arc += stepLen;
    arcs.push(arc);
    steps = i + 1;

    if (closesOnStart) {
      // Snap the last vertex exactly onto the start so the loop is gapless.
      points[points.length - 1] = start;
      arc -= distance(np, start);
      arcs[arcs.length - 1] = arc;
      turning += Math.abs(wrappedAngle(angleOf(prevDir ?? startDir), angleOf(startDir)));
      return {
        points,
        arcs,
        length: arc,
        turning,
        steps,
        closed: true,
        stop: {
          code: 'closed-loop',
          label: '闭合',
          message: `路径绕回起点 (与起点距离 ${distancePointSegment(start, p, np).toFixed(2)} ≤ ${tolerance.toFixed(2)}) 且方向与出发一致, 已精确闭合到起点。周长约 ${arc.toFixed(1)} 场景单位, 没有继续绕圈。`,
          at: start,
          detail: { circumference: arc },
        },
      };
    }

    // Returning near the start with a different heading is reported, not looped.
    if (
      arc >= settings.minLoopLength &&
      distancePointSegment(start, p, np) <= tolerance * 1.5 &&
      dot(unit(dir), unit(startDir)) <= 0.25
    ) {
      return {
        points,
        arcs,
        length: arc,
        turning,
        steps,
        closed: false,
        stop: {
          code: 'near-return',
          label: '绕回起点',
          message: `路径回到起点附近 (与起点距离 ${distance(np, start).toFixed(2)}), 但方向与出发时不同, 不按闭合处理, 就此停下。`,
          at: np,
          detail: { back: distance(np, start) },
        },
      };
    }

    // Fold-back onto any earlier part of the same path: a closed orbit that
    // need not pass through the start. Stop after one lap.
    const rejoin = grid.find(np, arc, steps, tolerance * 1.8, settings.minLoopLength);
    if (rejoin) {
      const rejoinDir = flowDir(field, rejoin.p, sign, settings);
      const align = rejoinDir ? dot(unit(dir), unit(rejoinDir)) : -1;
      if (align > 0.5) {
        return {
          points,
          arcs,
          length: arc,
          turning,
          steps,
          closed: false,
          stop: {
            code: 'orbital-loop',
            label: '进入闭合轨道',
            message: `路径绕行一圈后回到自身上 (与较早路径的距离 ${distance(np, rejoin.p).toFixed(2)}, 方向一致); 判定已进入闭合轨道, 只保留一圈就停下, 不会耗到长度上限。`,
            at: np,
            detail: { lapArc: arc },
          },
        };
      }
    }

    grid.insert(np, arc, steps);

    if (arc >= settings.maxLength) {
      return {
        points,
        arcs,
        length: arc,
        turning,
        steps,
        closed: false,
        stop: {
          code: 'max-length',
          label: '长度上限',
          message: `路径累计 ${arc.toFixed(0)} 场景单位, 达到长度上限 ${settings.maxLength.toFixed(0)}, 仍未出画面也未闭合, 停在当前点。`,
          at: np,
          detail: { length: arc },
        },
      };
    }
  }

  return {
    points,
    arcs,
    length: arc,
    turning,
    steps,
    closed: false,
    stop: { code: 'probe-limit', label: '步数上限', message: '步数达到安全上限, 停在当前点。', at: points[points.length - 1]! },
  };
}

function traceOne(field: FlowField, start: Vec2, sign: 1 | -1, settings: TraceSettings): PathLine {
  return { ...traceCore(field, start, sign, settings), direction: sign };
}

/** Combine backward and forward legs into one continuous polyline. */
export function joinedPath(result: TraceResult): Vec2[] {
  if (result.looped) return result.forward.points.slice();
  const back = result.backward.points;
  const fwd = result.forward.points;
  const out: Vec2[] = [];
  for (let i = back.length - 1; i >= 0; i -= 1) out.push(back[i]!);
  for (let i = 1; i < fwd.length; i += 1) out.push(fwd[i]!);
  return out;
}

export function joinedLength(result: TraceResult): number {
  return result.looped ? result.forward.length : result.forward.length + result.backward.length;
}

/**
 * Trace from a start point along the flow and against it. When the forward
 * leg closes into a loop, the backward traversal is the same geometric loop,
 * so it is reported once and reversed rather than traced as a second curve.
 */
export function traceStreamline(
  field: FlowField,
  start: Vec2,
  settings: TraceSettings = DEFAULT_TRACE,
): TraceResult {
  const forward = traceOne(field, start, 1, settings);
  if (forward.closed) {
    const endArc = forward.arcs[forward.arcs.length - 1] ?? 0;
    const revArcs = forward.arcs.map((a) => endArc - a);
    const backward: PathLine = {
      direction: -1,
      points: forward.points.slice().reverse(),
      arcs: revArcs,
      length: forward.length,
      turning: forward.turning,
      steps: forward.steps,
      closed: true,
      stop: {
        ...forward.stop,
        message: '反向沿同一条闭合环行走, 路径与正向完全相同; 这里只画一条, 避免叠圈。',
      },
    };
    return { start, forward, backward, looped: true };
  }
  const backward = traceOne(field, start, -1, settings);
  return { start, forward, backward, looped: false };
}

/** Probe a point: velocity, direction, speed and swirl sense as rendered. */
export function probeField(field: FlowField, pos: Vec2): ProbeReading {
  const v = field.sample(pos);
  const speed = length(v);
  const blocked = field.block(pos);
  return {
    pos,
    v,
    speed,
    angleDeg: speed > 0 ? (angleOf(v) * 180) / Math.PI : 0,
    blocked,
    outside: !rectContains(field.extent, pos),
    swirl: field.swirlSense(pos),
  };
}

/** Convert a screen pixel tolerance into a scene-unit closure tolerance. */
export function closureToleranceForScale(scale: number, pixels = 3): number {
  return clamp(pixels / Math.max(scale, 1e-6), 0.2, 3);
}

export function settingsForCamera(
  scale: number,
  base: TraceSettings = DEFAULT_TRACE,
): TraceSettings {
  return {
    ...base,
    closureTolerance: Math.max(base.closureTolerance, closureToleranceForScale(scale)),
  };
}

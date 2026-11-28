import type { FlowField, Rect, TraceSettings, Vec2 } from './types';
import { DEFAULT_TRACE } from './types';
import { traceStreamline } from './tracer';
import { distance, length, sub, unit } from './vec';

/**
 * Ground-truth fields used by the local verification suite.
 *
 * These are NOT part of the three drawing pictures; they exist only so the
 * tracer can be checked against an exact analytic answer on a local run.
 */

export const TEST_EXTENT: Rect = { x0: -120, y0: -120, x1: 120, y1: 120 };

/** Constant uniform flow to the right: streamlines must be straight lines. */
export const uniformField: FlowField = {
  id: 'vortex', // reused id is fine; tests reference the object directly
  title: 'uniform',
  kicker: 'test',
  description: 'constant',
  hint: '',
  extent: TEST_EXTENT,
  sample: () => ({ x: 1, y: 0 }),
  block: () => null,
  landmark: { kind: 'solid', center: { x: 0, y: 0 }, radius: 1, label: '' },
  decor: { kind: 'vortex', center: { x: 0, y: 0 }, coreRadius: 1 },
  swirlSense: () => null,
};

export interface CircleFieldOptions {
  center: Vec2;
  radius: number;
  /** +1 = counter-clockwise in math coords. */
  sense: 1 | -1;
  /** Constant angular speed; path point speed = |omega| * radius. */
  omega: number;
}

/** Exact circular orbit: velocity is purely tangential. */
export function circleField(opts: CircleFieldOptions): FlowField {
  const { center, radius, sense, omega } = opts;
  return {
    id: 'vortex',
    title: 'circle',
    kicker: 'test',
    description: 'analytic circle',
    hint: '',
    extent: TEST_EXTENT,
    sample: (p: Vec2): Vec2 => {
      const r = length(sub(p, center));
      if (r === 0) return { x: 0, y: 0 };
      const t = unit({ x: -(p.y - center.y), y: p.x - center.x });
      const speed = Math.abs(omega) * r;
      return { x: t.x * speed * sense, y: t.y * speed * sense };
    },
    block: () => null,
    landmark: { kind: 'solid', center, radius, label: '' },
    decor: { kind: 'vortex', center, coreRadius: radius },
    swirlSense: () => null,
  };
}

export interface LineDeviation {
  points: Vec2[];
  start: Vec2;
  direction: Vec2;
  stopAt: Vec2;
  maxPerpendicular: number;
  meanPerpendicular: number;
  meanSpeed: number;
  speedSpread: number;
  /** Arc length vs straight expectation. */
  lengthRatio: number;
  stopCode: string;
  endError: number;
}

/**
 * Check one traced leg against a straight line at constant speed.
 * The tracer uses fixed arc-length RK4 steps on a constant field, so the
 * perpendicular deviation should be ~0 and speed should be exactly constant.
 */
export function measureStraightness(
  field: FlowField,
  start: Vec2,
  settings: TraceSettings = DEFAULT_TRACE,
): LineDeviation {
  const res = traceStreamline(field, start, settings);
  const line = res.forward;
  const dir = { x: 1, y: 0 }; // uniform field flows +x
  let maxPerp = 0;
  let sumPerp = 0;
  const speeds: number[] = [];
  for (let i = 0; i < line.points.length; i += 1) {
    const p = line.points[i]!;
    // Perpendicular distance from the line through `start` with direction `dir`.
    const d = sub(p, start);
    const perp = Math.abs(d.x * dir.y - d.y * dir.x);
    maxPerp = Math.max(maxPerp, perp);
    sumPerp += perp;
    speeds.push(length(field.sample(p)));
  }
  const meanSpeed = speeds.reduce((a, b) => a + b, 0) / Math.max(1, speeds.length);
  const speedSpread =
    speeds.length === 0
      ? 0
      : Math.max(...speeds) - Math.min(...speeds);
  return {
    points: line.points,
    start,
    direction: dir,
    stopAt: line.stop.at,
    maxPerpendicular: maxPerp,
    meanPerpendicular: sumPerp / Math.max(1, speeds.length),
    meanSpeed,
    speedSpread,
    lengthRatio: line.length / Math.max(1e-9, Math.abs(line.points[line.points.length - 1]!.x - start.x)),
    stopCode: line.stop.code,
    endError: 0,
  };
}

export interface CircleDeviation {
  points: Vec2[];
  center: Vec2;
  radius: number;
  stopAt: Vec2;
  radialMax: number;
  radialMean: number;
  /** Number of full turns accumulated. */
  turns: number;
  closingError: number;
  closed: boolean;
  stopCode: string;
  length: number;
  expectedCircumference: number;
  steps: number;
}

/** Check a traced orbit against an analytic circle of known radius. */
export function measureCircle(
  field: FlowField,
  center: Vec2,
  radius: number,
  start: Vec2,
  settings: TraceSettings = DEFAULT_TRACE,
): CircleDeviation {
  const res = traceStreamline(field, start, settings);
  const line = res.forward;
  let radialMax = 0;
  let radialSum = 0;
  for (const p of line.points) {
    const r = distance(p, center);
    const e = Math.abs(r - radius);
    radialMax = Math.max(radialMax, e);
    radialSum += e;
  }
  const totalTurn = line.turning;
  const expected = 2 * Math.PI * radius;
  const closing = distance(line.points[line.points.length - 1]!, start);
  return {
    points: line.points,
    center,
    radius,
    stopAt: line.stop.at,
    radialMax,
    radialMean: radialSum / Math.max(1, line.points.length),
    turns: totalTurn / (2 * Math.PI),
    closingError: closing,
    closed: line.closed,
    stopCode: line.stop.code,
    length: line.length,
    expectedCircumference: expected,
    steps: line.steps,
  };
}

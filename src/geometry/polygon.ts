/**
 * Pure 2D convex-polygon math. No three.js and no DOM: shared by the browser
 * app, the export importer and the headless validator.
 *
 * Convention: points are CCW seen from +Z, millimetres. For a CCW polygon the
 * outward normal of an edge is its right normal (dy, -dx).
 */

import { NO_LIMIT } from '../types';
import type { ConvexPoly, EdgeNormal, ProfileIssue, ProfileValidationResult, Vec2 } from '../types';

export const EPS = 1e-6;
/** Polygon offsets are rounded to this many decimals so paths stay identical. */
const ROUND = 1e4;

export function roundCoord(v: number): number {
  return Math.round(v * ROUND) / ROUND;
}

export function roundPoly(points: readonly Vec2[]): Vec2[] {
  let out = points.map((p) => [roundCoord(p[0]), roundCoord(p[1])] as Vec2);
  out = dedupeConsecutive(out);
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (first[0] === last[0] && first[1] === last[1]) out = out.slice(0, -1);
  }
  return out;
}

function dedupeConsecutive(points: Vec2[]): Vec2[] {
  return points.filter((p, i) => i === 0 || p[0] !== points[i - 1][0] || p[1] !== points[i - 1][1]);
}

export function add(a: Vec2, b: Vec2): Vec2 {
  return [a[0] + b[0], a[1] + b[1]];
}
export function sub(a: Vec2, b: Vec2): Vec2 {
  return [a[0] - b[0], a[1] - b[1]];
}
export function scale(a: Vec2, s: number): Vec2 {
  return [a[0] * s, a[1] * s];
}
export function dot(a: Vec2, b: Vec2): number {
  return a[0] * b[0] + a[1] * b[1];
}
export function cross(a: Vec2, b: Vec2): number {
  return a[0] * b[1] - a[1] * b[0];
}
export function length(a: Vec2): number {
  return Math.hypot(a[0], a[1]);
}
export function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}
export function normalize(a: Vec2): Vec2 {
  const l = length(a);
  return l < EPS ? [0, 0] : [a[0] / l, a[1] / l];
}
/** Outward normal of a CCW edge with direction d: right normal. */
export function outwardNormal(d: Vec2): Vec2 {
  return normalize([d[1], -d[0]]);
}

/** Signed area (positive for CCW). */
export function signedArea(points: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    s += cross(a, b);
  }
  return s / 2;
}

export function computeNormals(points: readonly Vec2[]): EdgeNormal[] {
  return points.map((p, i) => {
    const q = points[(i + 1) % points.length];
    const n = outwardNormal([q[0] - p[0], q[1] - p[1]]);
    return { n, d: dot(n, p) };
  });
}

export function edgeLengths(points: readonly Vec2[]): number[] {
  return points.map((p, i) => distance(p, points[(i + 1) % points.length]));
}

/**
 * Exterior turning angle at each vertex. Positive at a convex corner of a CCW
 * polygon, 0 at a straight vertex, negative at a reflex corner.
 */
export function turningAngles(points: readonly Vec2[]): number[] {
  const n = points.length;
  const edges = points.map((p, i) => sub(points[(i + 1) % n], p));
  return points.map((_, i) => {
    const a = edges[(i + n - 1) % n];
    const b = edges[i];
    return Math.atan2(cross(a, b), dot(a, b));
  });
}

/**
 * Largest uniform inset t for which edge i (i -> i+1) keeps positive length.
 * Each endpoint corner consumes t * tan(turn / 2) of the edge. Returns +∞ for
 * degenerate input that cannot be analysed.
 */
export function perEdgeClearance(points: readonly Vec2[], edge: number): number {
  const n = points.length;
  if (n < 3) return NO_LIMIT;
  const turns = turningAngles(points);
  const tanStart = Math.max(0, Math.tan(turns[edge] / 2));
  const tanEnd = Math.max(0, Math.tan(turns[(edge + 1) % n] / 2));
  const sum = tanStart + tanEnd;
  if (sum < EPS) return NO_LIMIT;
  return distance(points[edge], points[(edge + 1) % n]) / sum;
}

/** Inward offset A_i = -(n_prev + n_next) / (1 + n_prev·n_next) per mm. */
export function insetDirection(points: readonly Vec2[], index: number): Vec2 {
  const n = points.length;
  const normals = computeNormals(points);
  const prev = normals[(index + n - 1) % n].n;
  const next = normals[index].n;
  const denom = 1 + dot(prev, next);
  if (denom < EPS) return [0, 0];
  return scale(add(prev, next), -1 / denom);
}

/**
 * Offset polygon at uniform chamfer width. q_i = p_i + width * insetDirection.
 * Exact for convex polygons while width < per-edge clearance; at or beyond the
 * clearance the short edge collapses and eventually self-intersects.
 */
export function insetPoints(points: readonly Vec2[], width: number): Vec2[] {
  if (width <= 0) return points.map((p) => [p[0], p[1]] as Vec2);
  return points.map((p, i) => {
    const d = insetDirection(points, i);
    return [roundCoord(p[0] + d[0] * width), roundCoord(p[1] + d[1] * width)] as Vec2;
  });
}

export function polygonCentroid(points: readonly Vec2[]): Vec2 {
  let ax = 0;
  let ay = 0;
  let a2 = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const q = points[(i + 1) % points.length];
    const cr = cross(p, q);
    ax += (p[0] + q[0]) * cr;
    ay += (p[1] + q[1]) * cr;
    a2 += cr;
  }
  if (Math.abs(a2) < EPS) {
    const n = Math.max(points.length, 1);
    return [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
  }
  return [ax / (3 * a2), ay / (3 * a2)];
}

export function analyzePolygon(points: readonly Vec2[]): ConvexPoly {
  const turns = turningAngles(points);
  const angles = turns.map((t) => Math.PI - t);
  // A(t) = A - P t + K t² for the inward offset; K = Σ cot(interior/2), and
  // cot(interior/2) = tan(turn/2).
  const cot = turns.map((t) => Math.tan(t / 2));
  const clearances = points.map((_, i) => perEdgeClearance(points, i));
  const lens = edgeLengths(points);
  return {
    points: points.map((p) => [p[0], p[1]] as Vec2),
    normals: computeNormals(points),
    edgeLengths: lens,
    interiorAngles: angles,
    cornerCot: cot,
    perEdgeClearance: clearances,
    area: signedArea(points),
    perimeter: lens.reduce((a, b) => a + b, 0),
  };
}

/**
 * Validate a raw profile produced by dragging or by importing a file. Every
 * message names the offending corner or edge so the UI can point at it.
 */
export function validateProfile(
  raw: readonly Vec2[],
  options: { upperWidth?: number; lowerWidth?: number } = {},
): ProfileValidationResult {
  const errors: ProfileIssue[] = [];
  const warnings: ProfileIssue[] = [];
  const fail = (): ProfileValidationResult => ({ ok: false, errors, warnings, convexityError: 0, maxChamfer: 0, points: [] });

  const points: Vec2[] = raw.map((p) => [p[0], p[1]] as Vec2);
  if (points.length < 3) {
    errors.push({
      code: 'too-few-points',
      severity: 'error',
      message: `至少需要 3 个角点，当前只有 ${points.length} 个。`,
      points: points.map((_, i) => i),
    });
    return fail();
  }
  const badCoord = points.map((p, i) => (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) ? i : -1)).filter((i) => i >= 0);
  if (badCoord.length) {
    errors.push({
      code: 'non-finite',
      severity: 'error',
      message: `角点 #${badCoord.join(', #')} 的坐标不是有效数字。`,
      points: badCoord,
    });
    return fail();
  }

  const dup: number[] = [];
  points.forEach((p, i) => {
    if (i > 0 && p[0] === points[i - 1][0] && p[1] === points[i - 1][1]) dup.push(i - 1, i);
  });
  if (points.length > 1 && points[0][0] === points[points.length - 1][0] && points[0][1] === points[points.length - 1][1]) {
    dup.push(0, points.length - 1);
  }
  if (dup.length) {
    errors.push({
      code: 'duplicate-point',
      severity: 'error',
      message: `角点 #${[...new Set(dup)].join(' 与 #')} 和相邻角点重合，请拖开或撤销这次拖动。`,
      points: [...new Set(dup)],
    });
    return fail();
  }

  const lens = edgeLengths(points);
  const minEdge = Math.min(...lens);
  const area = signedArea(points);
  if (Math.abs(area) < EPS) {
    errors.push({
      code: 'zero-area',
      severity: 'error',
      message: '轮廓面积为 0：所有角点共线或互相重合，无法拉伸。',
    });
    return fail();
  }
  if (minEdge < 1e-3) {
    const idx = lens.indexOf(minEdge);
    errors.push({
      code: 'degenerate-edge',
      severity: 'error',
      message: `边 #${idx} 只有 ${minEdge.toFixed(4)} mm，小于 0.001 mm，倒角会在那里塌掉。`,
      edge: idx,
      points: [idx, (idx + 1) % points.length],
      severityValue: minEdge,
    });
    return fail();
  }
  if (area < 0) {
    errors.push({
      code: 'ccw',
      severity: 'error',
      message: '轮廓变成了顺时针（面积符号为负），拉伸面会朝内。请把越界的角点拖回去。',
    });
    return fail();
  }

  const turns = turningAngles(points);
  let convexityError = 0;
  for (let i = 0; i < turns.length; i++) {
    if (turns[i] < -1e-4) {
      const sev = -turns[i] * (lens[i] + lens[(i + turns.length - 1) % turns.length]) / 2;
      convexityError = Math.max(convexityError, sev);
      const p = points[i];
      errors.push({
        code: 'concave',
        severity: 'error',
        message: `角点 #${i} (${p[0].toFixed(2)}, ${p[1].toFixed(2)}) 变成凹角（内角 ${(Math.PI - turns[i]).toFixed(1)}°）。凸轮廓的内缩倒角会在凹角处自交，不能使用。`,
        points: [i],
        severityValue: sev,
      });
    }
  }
  // A single reflex corner is usually the drag target; rank by severity for the
  // summary line but keep every offending vertex listed in the detail list.

  const clearances = points.map((_, i) => perEdgeClearance(points, i));
  const rawMax = Math.min(...clearances);
  const maxChamfer = Math.max(0, Math.floor(rawMax * 1000) / 1000);
  for (const [label, w] of [
    ['上盖', options.upperWidth],
    ['下盖', options.lowerWidth],
  ] as const) {
    if (w !== undefined && w > rawMax + 1e-9) {
      const clamped = Math.max(0, rawMax - 0.001);
      warnings.push({
        code: 'clearance',
        severity: 'warning',
        message: `${label}请求的倒角宽度 ${w.toFixed(2)} mm 超过轮廓能容纳的 ${maxChamfer.toFixed(3)} mm，网格将收窄到 ${clamped.toFixed(3)} mm。`,
      });
    }
  }

  if (errors.length) return { ok: false, errors, warnings, convexityError, maxChamfer, points: [] };
  return {
    ok: true,
    errors,
    warnings,
    convexityError,
    maxChamfer,
    points: points.map((p) => [p[0], p[1]] as Vec2),
  };
}

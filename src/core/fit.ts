/**
 * Clamping requested chamfer widths to what the profile and the extrusion
 * height can actually hold. Pure math, shared by the app and the validator.
 *
 * The chamfer is a 45° cut: the lid face is inset uniformly by `width` mm in
 * XY and the wall stops `width` mm short in Z. A short edge of length L whose
 * endpoints turn by t1 / t2 can hold an inset of L / (tan(t1/2) + tan(t2/2))
 * before the inset edge collapses to zero length; a hair past that the inset
 * folds through itself. We clamp a small SAFETY_MARGIN below that limit so
 * no existing face can flip over.
 */

import { NO_LIMIT } from '../types';
import type { ChamferFit, ConvexPoly, EndConfig, EndFit, Vec2 } from '../types';
import { distance, turningAngles } from '../geometry/polygon';

/** Safety margin under the geometric collapse limit, mm. */
export const SAFETY_MARGIN = 0.02;
/** Smallest straight wall band we keep between the two chamfers, mm. */
export const MIN_WALL_BAND = 0.5;
/** Widths are floored to this many decimals so clamping never rounds up. */
const WIDTH_FLOOR = 1e3;

export function floorWidth(w: number): number {
  if (!Number.isFinite(w)) return 0;
  return Math.max(0, Math.floor(w * WIDTH_FLOOR + 1e-9) / WIDTH_FLOOR);
}

/** Per-edge chamfer limits: L / (tan(t1/2) + tan(t2/2)) minus SAFETY_MARGIN. */
export function perEdgeLimits(poly: ConvexPoly): number[] {
  return poly.perEdgeClearance.map((c) =>
    c >= NO_LIMIT / 2 ? NO_LIMIT : floorWidth(Math.max(0, c - SAFETY_MARGIN)),
  );
}

/** Tightest edge index, or -1 when every edge is effectively unbounded. */
export function limitingEdge(limits: readonly number[]): number {
  let idx = -1;
  let best = Infinity;
  limits.forEach((l, i) => {
    if (l < best) {
      best = l;
      idx = i;
    }
  });
  return idx;
}

/**
 * Clamp both ends. Each end is limited by the tightest edge; both are also
 * limited by the height, since the two chamfers share one side wall. When they
 * would overlap, they shrink proportionally so their requested ratio survives
 * and the wall band never goes negative.
 */
export function computeFit(
  poly: ConvexPoly,
  height: number,
  upper: EndConfig,
  lower: EndConfig,
): ChamferFit {
  const limits = perEdgeLimits(poly);
  const clearanceLimit = Math.min(...limits);
  const reqU = Math.max(0, Number.isFinite(upper.width) ? upper.width : 0);
  const reqL = Math.max(0, Number.isFinite(lower.width) ? lower.width : 0);

  let wU = floorWidth(Math.min(reqU, clearanceLimit));
  let wL = floorWidth(Math.min(reqL, clearanceLimit));
  const h = Math.max(0, Number.isFinite(height) ? height : 0);
  // Keep a small straight wall band when the box is tall enough to have one:
  // two chamfers meeting at a knife edge is not a face fold, but it reads as a
  // degenerate model and gives the wall no room.
  const heightBudget = h > MIN_WALL_BAND ? h - MIN_WALL_BAND : h;
  let heightClamped = false;
  if (wU + wL > heightBudget) {
    const f = wU + wL > 0 ? heightBudget / (wU + wL) : 1;
    wU = floorWidth(wU * f);
    wL = floorWidth(wL * f);
    heightClamped = true;
  }

  const makeEnd = (req: number, eff: number, cfg: EndConfig): EndFit => ({
    requested: req,
    effective: eff,
    clearanceLimit,
    heightClamped: heightClamped && eff < req - 1e-9,
    clamped: eff < req - 1e-9,
    clampedEdges: limits.map((l, i) => (l < req - 1e-9 ? i : -1)).filter((i) => i >= 0),
    perEdgeLimit: limits,
    segments: Math.max(1, Math.round(cfg.segments)),
  });

  return {
    upper: makeEnd(reqU, wU, upper),
    lower: makeEnd(reqL, wL, lower),
    wallBand: Math.max(0, floorWidth(h - wU - wL)),
    bandLimit: h,
    clearanceLimit,
    heightClamped,
  };
}

/** Candidate short edges, shortest first, for the section picker. */
export function candidateEdges(poly: ConvexPoly, count = 8): { edge: number; length: number }[] {
  return poly.edgeLengths
    .map((length, edge) => ({ edge, length }))
    .sort((a, b) => a.length - b.length || a.edge - b.edge)
    .slice(0, count);
}

export interface EdgeSectionInfo {
  edge: number;
  length: number;
  from: Vec2;
  to: Vec2;
  /** Max chamfer this edge can hold, also bounded by the height budget, mm. */
  usable: number;
  /** Chamfer actually applied at this end after the global clamp, mm. */
  applied: number;
  requested: number;
  /** Share of the edge eaten at each endpoint by the corner chamfers, mm. */
  cornerConsumption: [number, number];
  /** Straight cap-edge length left between the chamfer corners, mm. */
  straightRemainder: number;
  /** True when this end's requested width exceeds what this edge can hold. */
  limited: boolean;
  /** True when the height budget, not the edge, is the tighter limit. */
  heightLimited: boolean;
  /** Global limit shared by every edge of this end, mm. */
  globalLimit: number;
  /** Edge that sets the global limit, -1 if unbounded. */
  globalLimiterEdge: number;
}

/**
 * Section facts for one edge: original length, usable chamfer width (own edge
 * limit and height budget), and what is actually applied at the chosen end.
 */
export function edgeSectionInfo(
  poly: ConvexPoly,
  edge: number,
  fit: ChamferFit,
  end: 'upper' | 'lower',
): EdgeSectionInfo {
  const n = poly.points.length;
  const e = ((edge % n) + n) % n;
  const endFit = end === 'upper' ? fit.upper : fit.lower;
  const other = end === 'upper' ? fit.lower : fit.upper;
  const turns = turningAngles(poly.points);
  const ownLimit = endFit.perEdgeLimit[e];
  const heightBudget = Math.max(0, floorWidth(fit.bandLimit - other.effective));
  const usable = floorWidth(Math.min(ownLimit, heightBudget));
  const heightLimited = heightBudget < ownLimit - 1e-9;
  const w = endFit.effective;
  const tStart = Math.abs(Math.tan(turns[e] / 2)) * w;
  const tEnd = Math.abs(Math.tan(turns[(e + 1) % n] / 2)) * w;
  const length = distance(poly.points[e], poly.points[(e + 1) % n]);
  return {
    edge: e,
    length,
    from: poly.points[e],
    to: poly.points[(e + 1) % n],
    usable,
    applied: w,
    requested: endFit.requested,
    cornerConsumption: [tStart, tEnd],
    straightRemainder: Math.max(0, length - tStart - tEnd),
    limited: endFit.requested > usable + 1e-9,
    heightLimited,
    globalLimit: endFit.clearanceLimit,
    globalLimiterEdge: limitingEdge(endFit.perEdgeLimit),
  };
}


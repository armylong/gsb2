import type { FlowField, StartPoint, TraceSettings, Vec2 } from './types';
import { DEFAULT_TRACE } from './types';
import { generateAutoStarts, mulberry32 } from './seeds';
import { joinedPath, traceStreamline } from './tracer';
import { distance } from './vec';
import type { Rect } from './vec';

export interface DistinctSeedOptions {
  field: FlowField;
  visible: Rect;
  /** Desired scene-space line spacing (this is what "density" controls). */
  spacing: number;
  seed: number;
  settings?: TraceSettings;
  maxCount?: number;
  /** Minimum path-to-path separation, as a fraction of `spacing`. */
  separationFactor?: number;
  /** Reject a candidate when this fraction of its path sits on a kept path. */
  overlapLimit?: number;
}

export interface DistinctSeedResult {
  starts: StartPoint[];
  /** Candidates generated before distinctness culling. */
  candidates: number;
  /** Candidates dropped because their path lay on top of a kept one. */
  overlapped: number;
  skipped: number;
  seed: number;
}

/** Spatial hash over kept path vertices for fast proximity queries. */
class PathHash {
  private cells = new Map<string, Vec2[]>();
  private cell: number;
  constructor(cell: number) {
    this.cell = cell;
  }
  private key(ix: number, iy: number): string {
    return `${ix},${iy}`;
  }
  add(points: Vec2[], stride = 3): void {
    for (let i = 0; i < points.length; i += stride) {
      const p = points[i]!;
      const k = this.key(Math.floor(p.x / this.cell), Math.floor(p.y / this.cell));
      const arr = this.cells.get(k);
      if (arr) arr.push(p);
      else this.cells.set(k, [p]);
    }
  }
  /**
   * Fraction of `points` that has a kept vertex within `radius`. A path that
   * merely crosses another gets a small overlap; a duplicate orbit gets a
   * large one, which is what the distinctness test should reject.
   */
  overlapFraction(points: Vec2[], radius: number, stride = 4): number {
    const r2 = radius * radius;
    let tested = 0;
    let hit = 0;
    for (let i = 0; i < points.length; i += stride) {
      const p = points[i]!;
      tested += 1;
      const ix = Math.floor(p.x / this.cell);
      const iy = Math.floor(p.y / this.cell);
      let found = false;
      for (let dy = -1; dy <= 1 && !found; dy += 1) {
        for (let dx = -1; dx <= 1 && !found; dx += 1) {
          const arr = this.cells.get(this.key(ix + dx, iy + dy));
          if (!arr) continue;
          for (const q of arr) {
            const ddx = q.x - p.x;
            const ddy = q.y - p.y;
            if (ddx * ddx + ddy * ddy <= r2) {
              found = true;
              break;
            }
          }
        }
      }
      if (found) hit += 1;
    }
    return tested === 0 ? 0 : hit / tested;
  }
}

/**
 * Sparse, *distinct* automatic starts.
 *
 * Plain grid seeding in a rotating field puts many starts at nearly the same
 * radius; their orbits then overlap and read as one thick band, which is
 * exactly the "is it circling or just passing" confusion. Here each candidate
 * is traced first and dropped when its path comes closer than
 * a fixed fraction of the target spacing to an already-kept path. The result is a set of
 * visually separate streamlines, and it remains fully deterministic: same
 * field + same view + same spacing + same seed reproduces the identical set.
 */
export function generateDistinctStarts(opts: DistinctSeedOptions): DistinctSeedResult {
  const settings = opts.settings ?? DEFAULT_TRACE;
  // Path separation and start separation are judged relative to the user's
  // spacing. Start separation is kept below the path threshold so that starts
  // on the same orbit can still be removed by the path test, not only by the
  // marker test.
  const separation = Math.max(1.2, opts.spacing * (opts.separationFactor ?? 0.15));
  const startSeparation = Math.max(1.0, separation * 0.7);
  const overlapLimit = opts.overlapLimit ?? 0.45;
  // Area budget: a spacing of `s` across the visible rect can host roughly
  // area / s² visually separate lines. That is what makes "weak density" read
  // as sparse rather than merely non-overlapping.
  const area = Math.max(0, (opts.visible.x1 - opts.visible.x0) * (opts.visible.y1 - opts.visible.y0));
  const areaTarget = Math.ceil(area / (opts.spacing * opts.spacing));
  const wanted = Math.max(3, Math.min(opts.maxCount ?? 70, areaTarget));
  // Over-generate candidates at a third of the requested spacing, so culling
  // still reaches the target count while candidate positions stay varied.
  const raw = generateAutoStarts({
    field: opts.field,
    visible: opts.visible,
    spacing: Math.max(1.2, opts.spacing * 0.34),
    seed: opts.seed,
    maxCount: Math.max(wanted * 6, 320),
  });

  // Visit candidates in a deterministic seeded order rather than row-major.
  // Row-major greedy culling otherwise lets the first rows claim every orbit,
  // leaving the upper half of the view empty.
  const order = raw.starts.map((_, i) => i);
  const rand = mulberry32(opts.seed);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = order[i]!;
    order[i] = order[j]!;
    order[j] = tmp;
  }

  const hash = new PathHash(Math.max(separation, 1));
  const kept: StartPoint[] = [];
  let overlapped = 0;

  for (const idx of order) {
    const candidate = raw.starts[idx]!;
    if (kept.length >= wanted) break;
    if (kept.length >= wanted) break;
    const trace = traceStreamline(opts.field, candidate.pos, settings);
    const path = joinedPath(trace);
    if (path.length < 2) {
      overlapped += 1;
      continue;
    }
    // Path distinctness: reject when too much of this path lies on a kept
    // one. A plain crossing stays well under the limit.
    if (hash.overlapFraction(path, separation) > overlapLimit) {
      overlapped += 1;
      continue;
    }
    // Start markers must also be separated so markers do not collide.
    if (kept.some((k) => distance(k.pos, candidate.pos) < startSeparation)) {
      overlapped += 1;
      continue;
    }
    hash.add(path);
    kept.push({ ...candidate, batch: opts.seed });
  }

  return {
    starts: kept,
    candidates: raw.starts.length,
    overlapped,
    skipped: raw.skipped,
    seed: opts.seed,
  };
}

import type { FieldId, StartPoint, Vec2 } from './types';
import type { FlowField } from './types';
import { distance, length, unit } from './vec';
import type { Rect } from './vec';

let nextId = 1;
export const resetIdCounter = (): void => {
  nextId = 1;
};

const makeId = (fieldId: FieldId, origin: 'manual' | 'auto'): string =>
  `${fieldId}-${origin}-${nextId++}`;

/** Deterministic hash-based PRNG, so a given seed always rolls the same batch. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeManualStart(fieldId: FieldId, pos: Vec2, now = Date.now()): StartPoint {
  return {
    id: makeId(fieldId, 'manual'),
    fieldId,
    origin: 'manual',
    pos,
    locked: false,
    batch: 0,
    createdAt: now,
  };
}

export interface AutoSeedOptions {
  field: FlowField;
  /** Scene-space rectangle the auto starts must fall inside. */
  visible: Rect;
  /** Desired world-space spacing between starts. Smaller = denser. */
  spacing: number;
  /** Re-roll seed: same view + same seed reproduces the same starts exactly. */
  seed: number;
  /** Maximum starts to place. */
  maxCount?: number;
}

export interface AutoSeedResult {
  starts: StartPoint[];
  batch: number;
  seed: number;
  /** Cells that were skipped because they were inside a no-flow region. */
  skipped: number;
}

/**
 * Deterministic start redistribution.
 *
 * The visible scene rectangle is divided into a hex-staggered grid at the
 * requested spacing; each candidate is jittered by the seeded PRNG, rejected
 * if it falls in a no-flow block or near-zero speed, then de-duplicated by a
 * minimum separation. Same field + same view rectangle + same seed therefore
 * produce the identical set — so "重新分布" is repeatable, and a new seed is a
 * new batch while older batches can be kept.
 */
export function generateAutoStarts(opts: AutoSeedOptions): AutoSeedResult {
  const { field, visible, spacing, seed } = opts;
  const maxCount = opts.maxCount ?? 160;
  const rand = mulberry32(seed);

  const minX = Math.max(visible.x0, field.extent.x0);
  const maxX = Math.min(visible.x1, field.extent.x1);
  const minY = Math.max(visible.y0, field.extent.y0);
  const maxY = Math.min(visible.y1, field.extent.y1);
  const w = maxX - minX;
  const h = maxY - minY;

  const cols = Math.max(1, Math.ceil(w / spacing));
  const rows = Math.max(1, Math.ceil(h / spacing));
  // Stagger every other column by half a row so lines never form visible
  // vertical rails; jitter breaks the residual grid.
  const cellW = w / cols;
  const cellH = h / rows;

  const candidates: Vec2[] = [];
  let skipped = 0;
  const minSep = spacing * 0.55;
  const minSep2 = minSep * minSep;

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const offsetY = col % 2 === 1 ? cellH * 0.5 : 0;
      const jx = (rand() - 0.5) * cellW * 0.45;
      const jy = (rand() - 0.5) * cellH * 0.45;
      const p: Vec2 = {
        x: minX + (col + 0.5) * cellW + jx,
        y: minY + (row + 0.5) * cellH + offsetY + jy,
      };
      if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) {
        skipped += 1;
        continue;
      }
      if (field.block(p)) {
        skipped += 1;
        continue;
      }
      if (length(field.sample(p)) < 0.15) {
        skipped += 1;
        continue;
      }
      let tooClose = false;
      for (const q of candidates) {
        const dx = q.x - p.x;
        const dy = q.y - p.y;
        if (dx * dx + dy * dy < minSep2) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) {
        skipped += 1;
        continue;
      }
      candidates.push(p);
      if (candidates.length >= maxCount) break;
    }
    if (candidates.length >= maxCount) break;
  }

  const batch = seed;
  const starts = candidates.map((pos, i) => ({
    id: `${field.id}-auto-${batch}-${i}`,
    fieldId: field.id,
    origin: 'auto' as const,
    pos,
    locked: false,
    batch,
    createdAt: 0,
  }));

  return { starts, batch, seed, skipped };
}

export interface FieldSwitchReport {
  carried: StartPoint[];
  /** Starts from the old field that have no meaning in the new one. */
  blocked: StartPoint[];
  locked: StartPoint[];
}

/**
 * When switching fields, keep every start in its scene position but classify
 * which ones are now inside a no-flow region (or outside the new frame) so the
 * UI can flag them. Classification is purely geometric: a start carried over
 * from the previous picture is judged against the new one.
 */
export function classifyFieldSwitch(field: FlowField, starts: StartPoint[]): FieldSwitchReport {
  const carried: StartPoint[] = [];
  const blocked: StartPoint[] = [];
  const locked: StartPoint[] = [];
  for (const s of starts) {
    const inFieldView =
      s.pos.x >= field.extent.x0 &&
      s.pos.x <= field.extent.x1 &&
      s.pos.y >= field.extent.y0 &&
      s.pos.y <= field.extent.y1;
    const dead = !inFieldView || field.block(s.pos) !== null || length(field.sample(s.pos)) < 0.05;
    if (dead) blocked.push(s);
    else carried.push(s);
    if (s.locked) locked.push(s);
  }
  return { carried, blocked, locked };
}

/** Minimum distance between two start ids for the UI to consider them distinct. */
export const samePosition = (a: Vec2, b: Vec2, eps = 1e-6): boolean => distance(a, b) <= eps;

export { unit };

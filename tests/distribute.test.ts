import { describe, expect, it } from 'vitest';
import { generateDistinctStarts } from '../src/core/distribute';
import { vortexField, confluenceField, obstacleField } from '../src/core/fields';
import { DEFAULT_TRACE } from '../src/core/types';
import { joinedPath, traceStreamline } from '../src/core/tracer';
import { distance } from '../src/core/vec';

const visible = { x0: -90, y0: -52, x1: 90, y1: 52 };

function minPathDistance(a: { x: number; y: number }[], b: { x: number; y: number }[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const p of a) {
    for (const q of b) {
      const d = distance(p, q);
      if (d < best) best = d;
    }
  }
  return best;
}

describe('distinct auto starts', () => {
  it('is fully deterministic for the same field, view, spacing and seed', () => {
    const a = generateDistinctStarts({
      field: vortexField,
      visible,
      spacing: 20,
      seed: 5,
      settings: DEFAULT_TRACE,
    });
    const b = generateDistinctStarts({
      field: vortexField,
      visible,
      spacing: 20,
      seed: 5,
      settings: DEFAULT_TRACE,
    });
    expect(a.starts.length).toBe(b.starts.length);
    expect(a.starts.map((s) => [s.pos.x, s.pos.y])).toEqual(b.starts.map((s) => [s.pos.x, s.pos.y]));
  });

  it('produces visibly separate streamlines, not stacked copies', () => {
    const res = generateDistinctStarts({
      field: vortexField,
      visible,
      spacing: 20,
      seed: 4,
      settings: DEFAULT_TRACE,
    });
    expect(res.starts.length).toBeGreaterThan(1);
    const paths = res.starts.map((s) => joinedPath(traceStreamline(vortexField, s.pos, DEFAULT_TRACE)));
    // Every pair of kept paths stays apart by at least the minimum separation.
    const separation = 20 * 0.15;
    for (let i = 0; i < paths.length; i += 1) {
      for (let j = i + 1; j < paths.length; j += 1) {
        expect(minPathDistance(paths[i]!, paths[j]!)).toBeGreaterThan(separation * 0.7);
      }
    }
  });

  it('gets sparser as the requested spacing grows', () => {
    const dense = generateDistinctStarts({
      field: vortexField,
      visible,
      spacing: 12,
      seed: 3,
      settings: DEFAULT_TRACE,
    });
    const sparse = generateDistinctStarts({
      field: vortexField,
      visible,
      spacing: 40,
      seed: 3,
      settings: DEFAULT_TRACE,
    });
    expect(sparse.starts.length).toBeLessThan(dense.starts.length);
  });

  it('gives both confluence inlets lines rather than one side only', () => {
    const res = generateDistinctStarts({
      field: confluenceField,
      visible,
      spacing: 24,
      seed: 9,
      settings: DEFAULT_TRACE,
      maxCount: 70,
    });
    expect(res.starts.some((s) => s.pos.y > 0)).toBe(true);
    expect(res.starts.some((s) => s.pos.y < 0)).toBe(true);
  });

  it('covers the obstacle picture on both sides of the island', () => {
    const res = generateDistinctStarts({
      field: obstacleField,
      visible,
      spacing: 24,
      seed: 6,
      settings: DEFAULT_TRACE,
    });
    const c = obstacleField.decor.center;
    expect(res.starts.some((s) => s.pos.y > c.y)).toBe(true);
    expect(res.starts.some((s) => s.pos.y < c.y)).toBe(true);
    expect(res.starts.some((s) => s.pos.x < c.x)).toBe(true);
  });
});

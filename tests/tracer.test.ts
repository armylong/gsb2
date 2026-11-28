import { describe, expect, it } from 'vitest';
import { DEFAULT_TRACE } from '../src/core/types';
import { vortexField, confluenceField, obstacleField } from '../src/core/fields';
import { traceStreamline, joinedPath, joinedLength, probeField } from '../src/core/tracer';
import { measureStraightness, measureCircle, uniformField, circleField } from '../src/core/reference';
import { generateAutoStarts, classifyFieldSwitch, makeManualStart } from '../src/core/seeds';
import { distance } from '../src/core/vec';
import { buildPathExport } from '../src/ui/state';
import type { EditorState } from '../src/ui/state';
import { initialCamera } from '../src/core/camera';

const s = DEFAULT_TRACE;

describe('reference fields: straight and circle', () => {
  it('uniform flow traces an exactly straight line at constant speed', () => {
    const m = measureStraightness(uniformField, { x: -88, y: 14 }, s);
    expect(m.maxPerpendicular).toBeLessThan(1e-6);
    expect(m.speedSpread).toBeLessThan(1e-6);
    expect(m.lengthRatio).toBeGreaterThan(0.999);
    expect(m.lengthRatio).toBeLessThan(1.001);
    expect(m.stopCode).toBe('out-of-frame');
  });

  it('analytic circle closes exactly on the reference radius without stacking laps', () => {
    const cf = circleField({ center: { x: 6, y: 0 }, radius: 22, sense: 1, omega: 0.3 });
    const m = measureCircle(cf, { x: 6, y: 0 }, 22, { x: 28, y: 0 }, s);
    expect(m.radialMax).toBeLessThan(1e-3);
    expect(m.radialMean).toBeLessThan(1e-4);
    expect(m.closed).toBe(true);
    expect(m.stopCode).toBe('closed-loop');
    expect(m.turns).toBeGreaterThan(0.9);
    expect(m.turns).toBeLessThan(1.15);
    expect(m.closingError).toBeLessThan(1e-9);
    expect(m.length).toBeLessThan(m.expectedCircumference * 1.05);
  });

  it('stops at the exact boundary when launched against the frame edge', () => {
    const res = traceStreamline(uniformField, { x: 100, y: 0 }, s);
    const end = res.forward.points[res.forward.points.length - 1]!;
    expect(res.forward.stop.code).toBe('out-of-frame');
    expect(end.x).toBeCloseTo(120, 6);
  });

  it('also runs counter-clockwise circles with the same accuracy', () => {
    const cf = circleField({ center: { x: 0, y: 0 }, radius: 14, sense: -1, omega: 0.5 });
    const m = measureCircle(cf, { x: 0, y: 0 }, 14, { x: 14, y: 0 }, s);
    expect(m.radialMax).toBeLessThan(1e-3);
    expect(m.closed).toBe(true);
    expect(m.turns).toBeLessThan(1.15);
  });
});

describe('vortex picture', () => {
  it('closes on the ring after roughly one lap, not after exhausting length', () => {
    const res = traceStreamline(vortexField, { x: 30, y: 0 }, s);
    expect(res.forward.stop.code).toBe('closed-loop');
    expect(res.looped).toBe(true);
    expect(res.forward.turning / (2 * Math.PI)).toBeGreaterThan(0.9);
    expect(res.forward.turning / (2 * Math.PI)).toBeLessThan(1.1);
    expect(res.forward.length).toBeLessThan(s.maxLength / 4);
    // The backward pass is the identical loop, not a second stacked curve.
    expect(res.backward.closed).toBe(true);
    expect(res.backward.points.length).toBe(res.forward.points.length);
  });

  it('reports the vortex core as the stop reason when tracing inward', () => {
    const res = traceStreamline(vortexField, { x: 12, y: 3 }, s);
    // Forward travels with the ring and spirals into the still core.
    expect(res.forward.stop.code).toBe('vortex-core');
    expect(res.forward.stop.message).toContain('旋涡中心');
    expect(distance(res.forward.stop.at, { x: 0, y: 0 })).toBeLessThan(9);
  });

  it('marks a start inside the eye as blocked with an explanation', () => {
    const res = traceStreamline(vortexField, { x: 1, y: 1 }, s);
    expect(res.forward.stop.code).toBe('start-blocked');
    expect(res.forward.points.length).toBe(1);
    expect(res.forward.stop.message).toContain('静止眼');
  });

  it('probe reports speed, angle and rendered swirl sense', () => {
    const p = probeField(vortexField, { x: 20, y: 0 });
    expect(p.speed).toBeGreaterThan(1);
    expect(p.swirl).toBe('clockwise');
    expect(Math.abs(p.angleDeg)).toBeLessThan(180);
    const inside = probeField(vortexField, { x: 0, y: 0 });
    expect(inside.speed).toBe(0);
    expect(inside.blocked?.code).toBe('vortex-core');
  });
});

describe('obstacle picture', () => {
  it('routes around the solid circle and never enters it', () => {
    // A path well clear of the island sweeps around it and stays outside.
    const res = traceStreamline(obstacleField, { x: -60, y: 20 }, s);
    for (const p of res.forward.points) {
      expect(distance(p, obstacleField.decor.center)).toBeGreaterThanOrEqual(
        obstacleField.decor.coreRadius - 1e-6,
      );
    }
    const last = res.forward.points[res.forward.points.length - 1]!;
    expect(res.forward.stop.code).toBe('out-of-frame');
    expect(last.x).toBeGreaterThan(99);
  });

  it('stops with a solid-area reason when a streamline would hit the island', () => {
    const res = traceStreamline(obstacleField, { x: -20, y: 4 }, s);
    const reasons = [res.forward.stop.code, res.backward.stop.code];
    expect(reasons).toContain('solid-area');
  });
});

describe('confluence picture', () => {
  it('both side inlets feed toward the core and stop with a clear reason', () => {
    for (const start of [
      { x: -90, y: -34 },
      { x: -90, y: 34 },
    ]) {
      const res = traceStreamline(confluenceField, start, s);
      expect(['confluence-core', 'low-speed', 'out-of-frame', 'max-length']).toContain(
        res.forward.stop.code,
      );
      const end = res.forward.points[res.forward.points.length - 1]!;
      expect(distance(end, confluenceField.landmark.center)).toBeLessThan(80);
    }
  });
});

describe('auto seeds', () => {
  it('same view + same seed reproduces the identical batch', () => {
    const a = generateAutoStarts({
      field: vortexField,
      visible: { x0: -90, y0: -50, x1: 90, y1: 50 },
      spacing: 14,
      seed: 7,
    });
    const b = generateAutoStarts({
      field: vortexField,
      visible: { x0: -90, y0: -50, x1: 90, y1: 50 },
      spacing: 14,
      seed: 7,
    });
    expect(a.starts.length).toBeGreaterThan(3);
    expect(a.starts.map((x) => [x.pos.x, x.pos.y])).toEqual(b.starts.map((x) => [x.pos.x, x.pos.y]));
  });

  it('different seeds and different spacing change the batch', () => {
    const base = { field: vortexField, visible: { x0: -90, y0: -50, x1: 90, y1: 50 }, spacing: 14 };
    const a = generateAutoStarts({ ...base, seed: 7 });
    const b = generateAutoStarts({ ...base, seed: 8 });
    expect(a.starts.length !== b.starts.length || a.starts[0]!.pos.x !== b.starts[0]!.pos.x).toBe(true);
    const sparse = generateAutoStarts({ ...base, seed: 7, spacing: 24 });
    expect(sparse.starts.length).toBeLessThan(a.starts.length);
  });

  it('never seeds inside a no-flow region and stays in the visible rect', () => {
    const a = generateAutoStarts({
      field: vortexField,
      visible: { x0: -90, y0: -50, x1: 90, y1: 50 },
      spacing: 8,
      seed: 3,
      maxCount: 400,
    });
    for (const st of a.starts) {
      expect(vortexField.block(st.pos)).toBeNull();
      expect(st.pos.x).toBeGreaterThanOrEqual(-90);
      expect(st.pos.x).toBeLessThanOrEqual(90);
      expect(st.pos.y).toBeGreaterThanOrEqual(-50);
      expect(st.pos.y).toBeLessThanOrEqual(50);
    }
  });
});

describe('field switching + export', () => {
  it('classifies old starts that land in the new field dead zone', () => {
    const starts = [
      makeManualStart('vortex', { x: 0, y: 0 }), // vortex eye AND obstacle island
      makeManualStart('vortex', { x: 4, y: -2 }), // lands inside obstacle island
      makeManualStart('vortex', { x: 70, y: 10 }), // fine in both pictures
    ];
    const report = classifyFieldSwitch(obstacleField, starts);
    expect(report.blocked.length).toBe(2);
    expect(report.blocked.map((x) => x.pos)).toEqual([
      { x: 0, y: 0 },
      { x: 4, y: -2 },
    ]);
    expect(report.carried.length).toBe(1);
  });

  it('exports scene coordinates and stop reasons, no screen pixels', () => {
    const start = makeManualStart('vortex', { x: 24, y: 0 });
    const fake: EditorState = {
      fieldId: 'vortex',
      camera: initialCamera({ width: 900, height: 600 }),
      viewport: { width: 900, height: 600 },
      fitScale: 1,
      mode: 'place',
      starts: [start],
      selectedId: start.id,
      blockedIds: new Set(),
      lockedIds: new Set(),
      traces: new Map([[start.id, traceStreamline(vortexField, start.pos, s)]]),
      autoSeedsOn: false,
      autoSpacing: 11,
      autoBatch: 0,
      autoSeed: 1,
    autoSeedView: null,
      showArrows: true,
      showGuides: true,
      probe: null,
      hover: null,
    };
    const out = buildPathExport(
      fake,
      '绕中心打转',
      { x0: -100, y0: -62.5, x1: 100, y1: 62.5 },
      { x0: -50, y0: -30, x1: 50, y1: 30 },
      new Date('2026-01-01T00:00:00Z'),
    );
    expect(out.coordinateSpace).toBe('scene');
    expect(out.starts.length).toBe(1);
    const leg = out.starts[0]!.legs[0]!;
    expect(leg.stop.code).toBe('closed-loop');
    expect(leg.points.length).toBeGreaterThan(3);
    // First point is the start scene coordinate.
    expect(leg.points[0]!.x).toBeCloseTo(24, 4);
    expect(leg.points[0]!.y).toBeCloseTo(0, 4);
    // Looped export carries a single leg, not a duplicate reverse leg.
    expect(out.starts[0]!.legs.length).toBe(1);
  });

  it('joined path merges forward and backward legs around the start', () => {
    const res = traceStreamline(obstacleField, { x: -30, y: 20 }, s);
    const pts = joinedPath(res);
    expect(pts.length).toBeGreaterThan(5);
    const total = joinedLength(res);
    expect(total).toBeGreaterThan(0);
  });
});

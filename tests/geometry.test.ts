import { describe, expect, it } from 'vitest';
import { analyzePolygon, insetPoints, perEdgeClearance, signedArea, turningAngles, validateProfile } from '../src/geometry/polygon';
import { computeFit, edgeSectionInfo, perEdgeLimits } from '../src/core/fit';
import { buildModel, MIN_WIDTH } from '../src/core/mesh';
import { exportToJson, importExportJson, compareMeshes } from '../src/core/exportImport';
import { PRESETS } from '../src/core/presets';
import { ProfileModel } from '../src/core/profileModel';
import { buildRenderMesh } from '../src/core/smoothing';
import { PART } from '../src/types';
import { checkClosed, checkVolume, checkNormals } from '../src/validate/checks';
import type { Vec2 } from '../src/types';

const rect: Vec2[] = [
  [0, 0],
  [140, 0],
  [140, 80],
  [0, 80],
];

/** A rectangle with one corner cut off, leaving L = d√2 short edges. */
function cutCorner(d: number): Vec2[] {
  return [
    [0, 0],
    [120, 0],
    [120 + d, d],
    [120 + d, 80],
    [0, 80],
  ];
}

describe('polygon analysis', () => {
  it('computes a CCW rectangle', () => {
    const poly = analyzePolygon(rect);
    expect(poly.area).toBeCloseTo(140 * 80, 6);
    expect(poly.edgeLengths).toEqual([140, 80, 140, 80]);
    expect(poly.normals[0].n[0]).toBeCloseTo(0, 9);
    expect(poly.normals[0].n[1]).toBeCloseTo(-1, 9);
  });

  it('finds the clearance of a short edge from its corner turns', () => {
    // d = 6 gives a 6√2 = 8.485 mm edge with two 45° corner turns.
    const pts = cutCorner(6);
    const poly = analyzePolygon(pts);
    const shortEdge = 1;
    expect(poly.edgeLengths[shortEdge]).toBeCloseTo(Math.hypot(6, 6), 6);
    const turns = turningAngles(pts);
    const expected = poly.edgeLengths[shortEdge] / (Math.tan(turns[shortEdge] / 2) + Math.tan(turns[shortEdge + 1] / 2));
    expect(perEdgeClearance(pts, shortEdge)).toBeCloseTo(expected, 6);
    expect(Math.min(...poly.perEdgeClearance)).toBeCloseTo(expected, 6);
  });

  it('insets a rectangle exactly', () => {
    const inset = insetPoints(rect, 5);
    expect(inset).toEqual([
      [5, 5],
      [135, 5],
      [135, 75],
      [5, 75],
    ]);
    expect(signedArea(inset)).toBeCloseTo(130 * 70, 6);
  });

  it('insets a corner by width/cos(half-angle)', () => {
    const pts = cutCorner(6); // 135° interior at the cut vertex
    const inset = insetPoints(pts, 3);
    const poly = analyzePolygon(pts);
    const vertex = 2;
    const cot = poly.cornerCot[vertex];
    const before = poly.interiorAngles[vertex];
    // Distance from the vertex to its inset is width / sin(angle/2).
    const dist = Math.hypot(inset[vertex][0] - pts[vertex][0], inset[vertex][1] - pts[vertex][1]);
    expect(dist).toBeCloseTo(3 / Math.sin(before / 2), 3);
    expect(cot).toBeCloseTo(Math.cos(before / 2) / Math.sin(before / 2), 6);
  });
});

describe('profile validation', () => {
  it('names the concave corner and rejects the shape', () => {
    const pts: Vec2[] = [
      [0, 0],
      [140, 0],
      [140, 80],
      [70, 10],
      [0, 80],
    ];
    const v = validateProfile(pts);
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => e.code === 'concave' && e.points?.includes(3))).toBe(true);
    expect(v.errors[0].message).toContain('#3');
  });

  it('rejects clockwise winding', () => {
    const cw = [...rect].reverse();
    const v = validateProfile(cw);
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => e.code === 'ccw')).toBe(true);
  });

  it('names a duplicate point pair', () => {
    const pts: Vec2[] = [
      [0, 0],
      [140, 0],
      [140, 0],
      [140, 80],
      [0, 80],
    ];
    const v = validateProfile(pts);
    expect(v.ok).toBe(false);
    expect(v.errors[0].code).toBe('duplicate-point');
    expect(v.errors[0].points).toEqual([1, 2]);
  });

  it('rejects fewer than three points', () => {
    expect(validateProfile([[0, 0], [10, 10]]).errors[0].code).toBe('too-few-points');
  });

  it('warns, but does not reject, when a chamfer exceeds the profile', () => {
    const v = validateProfile(cutCorner(6), { upperWidth: 20, lowerWidth: 20 });
    expect(v.ok).toBe(true);
    expect(v.maxChamfer).toBeLessThan(20);
    expect(v.warnings.some((w) => w.code === 'clearance')).toBe(true);
    expect(v.warnings[0].message).toContain('上盖');
  });

  it('accepts every built-in preset', () => {
    for (const p of PRESETS) {
      expect(validateProfile(p.points, { upperWidth: p.upper.width, lowerWidth: p.lower.width }).ok).toBe(true);
    }
  });
});

describe('chamfer fit clamping', () => {
  it('clamps a request past the shortest edge and reports the edge', () => {
    const pts = cutCorner(6);
    const poly = analyzePolygon(pts);
    const fit = computeFit(poly, 40, { width: 20, segments: 1 }, { width: 4, segments: 1 });
    expect(fit.upper.clamped).toBe(true);
    expect(fit.upper.clampedEdges.length).toBeGreaterThan(0);
    expect(fit.upper.effective).toBeLessThan(fit.upper.requested);
    expect(fit.upper.effective).toBeLessThanOrEqual(fit.clearanceLimit + 1e-9);
    expect(fit.lower.effective).toBeCloseTo(4, 6);
  });

  it('leaves an admissible request untouched', () => {
    const fit = computeFit(analyzePolygon(rect), 40, { width: 4, segments: 2 }, { width: 3, segments: 1 });
    expect(fit.upper.clamped).toBe(false);
    expect(fit.upper.effective).toBeCloseTo(4, 9);
    expect(fit.wallBand).toBeCloseTo(33, 9);
  });

  it('shrinks both ends when they would exceed the height', () => {
    const fit = computeFit(analyzePolygon(rect), 6, { width: 30, segments: 1 }, { width: 30, segments: 1 });
    expect(fit.heightClamped).toBe(true);
    expect(fit.upper.effective + fit.lower.effective).toBeLessThanOrEqual(6 + 1e-9);
    expect(fit.wallBand).toBeGreaterThanOrEqual(0);
  });

  it('keeps the applied width under the per-edge collapse limit', () => {
    const pts = cutCorner(6);
    const poly = analyzePolygon(pts);
    const limits = perEdgeLimits(poly);
    const fit = computeFit(poly, 40, { width: 500, segments: 1 }, { width: 500, segments: 1 });
    expect(fit.upper.effective).toBeLessThanOrEqual(Math.min(...limits) + 1e-9);
  });

  it('reports the selected edge usable/actual widths for both ends', () => {
    const pts = cutCorner(6);
    const poly = analyzePolygon(pts);
    const fit = computeFit(poly, 40, { width: 20, segments: 1 }, { width: 4, segments: 1 });
    const upper = edgeSectionInfo(poly, 1, fit, 'upper');
    expect(upper.length).toBeCloseTo(Math.hypot(6, 6), 6);
    expect(upper.applied).toBeCloseTo(fit.upper.effective, 9);
    expect(upper.usable).toBeLessThan(20);
    expect(upper.requested).toBeCloseTo(20, 9);
    const lower = edgeSectionInfo(poly, 1, fit, 'lower');
    expect(lower.applied).toBeCloseTo(4, 9);
  });
});

describe('mesh topology', () => {
  const cases: { name: string; pts: Vec2[]; upper: { width: number; segments: number }; lower: { width: number; segments: number } }[] = [
    { name: 'rect', pts: rect, upper: { width: 4, segments: 1 }, lower: { width: 3, segments: 1 } },
    { name: 'short', pts: cutCorner(6), upper: { width: 6, segments: 3 }, lower: { width: 6, segments: 2 } },
    { name: 'no chamfer', pts: rect, upper: { width: 0, segments: 1 }, lower: { width: 0, segments: 1 } },
    { name: 'full band', pts: rect, upper: { width: 19, segments: 1 }, lower: { width: 19, segments: 1 } },
  ];

  for (const c of cases) {
    it(`is closed, outward-facing and volumetrically correct: ${c.name}`, () => {
      const poly = analyzePolygon(c.pts);
      const fit = computeFit(poly, 40, c.upper, c.lower);
      const model = buildModel(poly, 40, fit);
      expect(checkClosed(model.mesh).ok).toBe(true);
      expect(checkVolume(model).ok).toBe(true);
      expect(checkNormals(model.mesh, poly.points).ok).toBe(true);
      const counts = new Map<number, number>();
      for (const p of model.mesh.parts) counts.set(p, (counts.get(p) ?? 0) + 1);
      expect(counts.get(PART.upperCap)).toBe(c.pts.length);
      expect(counts.get(PART.lowerCap)).toBe(c.pts.length);
      if (fit.upper.effective >= MIN_WIDTH) expect(counts.get(PART.upperChamfer)).toBeGreaterThan(0);
      if (fit.lower.effective >= MIN_WIDTH) expect(counts.get(PART.lowerChamfer)).toBeGreaterThan(0);
    });
  }

  it('subdividing the band adds triangles without changing the volume', () => {
    const poly = analyzePolygon(rect);
    const a = buildModel(poly, 40, computeFit(poly, 40, { width: 4, segments: 1 }, { width: 4, segments: 1 }));
    const b = buildModel(poly, 40, computeFit(poly, 40, { width: 4, segments: 5 }, { width: 4, segments: 1 }));
    expect(b.mesh.indices.length).toBeGreaterThan(a.mesh.indices.length);
    expect(checkVolume(b).volume).toBeCloseTo(checkVolume(a).volume, 6);
  });

  it('never flips a face when the width is far too large', () => {
    for (const preset of PRESETS) {
      const poly = analyzePolygon(preset.points);
      const want = Math.max(...poly.edgeLengths) * 5;
      const fit = computeFit(poly, preset.height, { width: want, segments: 1 }, { width: want, segments: 1 });
      const model = buildModel(poly, preset.height, fit);
      expect(checkClosed(model.mesh).ok).toBe(true);
      expect(checkVolume(model).volume).toBeGreaterThan(0);
      expect(checkVolume(model).ok).toBe(true);
      expect(checkNormals(model.mesh, poly.points).ok).toBe(true);
    }
  });
});

describe('smoothing and the lid-centre probe', () => {
  const poly = analyzePolygon(rect);
  const fit = computeFit(poly, 40, { width: 4, segments: 1 }, { width: 3, segments: 1 });
  const model = buildModel(poly, 40, fit);

  it('keeps the flat lid centre normal exact when smoothing is on', () => {
    const rm = buildRenderMesh(model, {
      enabled: true,
      angleDeg: 60,
      lidChamfer: true,
      chamferWall: true,
      wallLid: false,
      averageCapCentre: false,
    });
    expect(rm.probes.upper.tiltDeg).toBeCloseTo(0, 9);
    expect(rm.probes.lower.tiltDeg).toBeCloseTo(0, 9);
    expect(rm.probes.upper.used).toEqual([0, 0, 1]);
  });

  it('makes the naive centre bleed measurable, on both lids', () => {
    const rm = buildRenderMesh(model, {
      enabled: true,
      angleDeg: 60,
      lidChamfer: true,
      chamferWall: true,
      wallLid: false,
      averageCapCentre: true,
    });
    expect(rm.probes.upper.tiltDeg).toBeGreaterThan(1);
    expect(rm.probes.lower.tiltDeg).toBeGreaterThan(1);
  });

  it('welding never changes the rendered surface positions', () => {
    const off = buildRenderMesh(model, {
      enabled: false,
      angleDeg: 35,
      lidChamfer: false,
      chamferWall: false,
      wallLid: false,
      averageCapCentre: false,
    });
    const on = buildRenderMesh(model, {
      enabled: true,
      angleDeg: 60,
      lidChamfer: true,
      chamferWall: true,
      wallLid: true,
      averageCapCentre: false,
    });
    expect(off.indices.length / 3).toBe(on.indices.length / 3);
    const triSet = (rm: typeof on) => {
      const keys: string[] = [];
      for (let t = 0; t < rm.indices.length; t += 3) {
        const pts = [0, 1, 2]
          .map((k) => {
            const i = rm.indices[t + k];
            return [rm.positions[i * 3], rm.positions[i * 3 + 1], rm.positions[i * 3 + 2]]
              .map((v) => v.toFixed(3))
              .join(',');
          })
          .sort();
        keys.push(pts.join('|'));
      }
      return keys.sort();
    };
    expect(triSet(off)).toEqual(triSet(on));
  });
});

describe('export / import', () => {
  const build = (preset = PRESETS[1]) => {
    const poly = analyzePolygon(preset.points);
    const fit = computeFit(poly, preset.height, preset.upper, preset.lower);
    return { poly, fit, model: buildModel(poly, preset.height, fit) };
  };

  it('round-trips both lids and their chamfer geometry', () => {
    const { model } = build();
    const text = exportToJson({
      model,
      upper: PRESETS[1].upper,
      lower: PRESETS[1].lower,
      smoothing: {
        enabled: true,
        angleDeg: 35,
        lidChamfer: true,
        chamferWall: false,
        wallLid: false,
        averageCapCentre: false,
      },
      selectedEdge: 1,
    });
    const result = importExportJson(text);
    expect(result.ok).toBe(true);
    expect(result.meshVerified).toBe(true);
    const rebuilt = result.model!;
    expect(compareMeshes(model.mesh, rebuilt.mesh).equal).toBe(true);
    const counts = new Map<number, number>();
    for (const p of rebuilt.mesh.parts) counts.set(p, (counts.get(p) ?? 0) + 1);
    expect(counts.get(PART.upperCap)! > 0).toBe(true);
    expect(counts.get(PART.lowerCap)! > 0).toBe(true);
    expect(counts.get(PART.upperChamfer)! > 0).toBe(true);
    expect(counts.get(PART.lowerChamfer)! > 0).toBe(true);
    expect(result.payload!.upper.width).toBe(PRESETS[1].upper.width);
    expect(result.payload!.lower.width).toBe(PRESETS[1].lower.width);
  });

  it('rejects a file whose lower lid chamfer triangles are missing', () => {
    const { model } = build();
    const text = exportToJson({
      model,
      upper: PRESETS[1].upper,
      lower: PRESETS[1].lower,
      smoothing: {
        enabled: true,
        angleDeg: 35,
        lidChamfer: true,
        chamferWall: false,
        wallLid: false,
        averageCapCentre: false,
      },
      selectedEdge: 1,
    });
    const tampered = JSON.parse(text);
    // Drop every lower-chamfer triangle from the embedded mesh.
    const keep: number[] = [];
    const newParts: number[] = [];
    for (let t = 0; t < tampered.mesh.parts.length; t++) {
      if (tampered.mesh.parts[t] === PART.lowerChamfer) continue;
      keep.push(tampered.mesh.indices[t * 3], tampered.mesh.indices[t * 3 + 1], tampered.mesh.indices[t * 3 + 2]);
      newParts.push(tampered.mesh.parts[t]);
    }
    tampered.mesh.indices = keep;
    tampered.mesh.parts = newParts;
    const result = importExportJson(JSON.stringify(tampered));
    expect(result.ok).toBe(true); // rebuild still succeeds ...
    expect(result.meshVerified).toBe(false); // ... but the file is flagged
    expect(result.warnings.join(' ')).toContain('不一致');
  });

  it('rejects malformed input with a specific message', () => {
    const result = importExportJson('{"version":2}');
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes('version'))).toBe(true);
  });

  it('rejects non-JSON input', () => {
    const result = importExportJson('not json');
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('JSON');
  });
});

describe('profile drag model', () => {
  it('keeps the committed shape when a released drag is invalid', () => {
    const p = new ProfileModel(rect);
    const before = p.points.map((q) => [...q]);
    p.beginDrag(2);
    const bad = p.dragTo([-50, -50]);
    expect(bad.ok).toBe(false);
    const after = p.endDrag();
    expect(after.ok).toBe(false);
    expect(p.points).toEqual(before);
    expect(p.state.rejected).toBe(true);
    expect(p.state.issues.length).toBeGreaterThan(0);
    // The rejected candidate is kept at the dropped corner, so the plan view
    // can show where the bad shape landed.
    expect(p.state.candidate[2]).toEqual([-50, -50]);
    // ... while the model still uses the pre-drag outline.
    expect(p.state.preview).toEqual(before);
  });

  it('commits a valid drag', () => {
    const p = new ProfileModel(rect);
    p.beginDrag(1);
    const v = p.dragTo([150, 0]);
    expect(v.ok).toBe(true);
    p.endDrag();
    expect(p.points[1][0]).toBe(150);
  });

  it('previewPoints follow the candidate only while it is valid', () => {
    const p = new ProfileModel(rect);
    p.beginDrag(1);
    p.dragTo([150, 0]);
    expect(p.previewPoints[1][0]).toBe(150);
    p.dragTo([-50, -50]);
    expect(p.previewPoints[1][0]).toBe(140); // last valid, not the invalid one
  });

  it('clears a rejection on reset', () => {
    const p = new ProfileModel(rect);
    p.beginDrag(1);
    p.dragTo([-50, -50]);
    p.endDrag();
    expect(p.state.rejected).toBe(true);
    p.reset(rect);
    expect(p.state.rejected).toBe(false);
  });
});

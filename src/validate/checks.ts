/**
 * Headless checks shared by `npm run verify` and the unit tests.
 * No DOM, no three.js: pure data in, structured results out.
 */

import { PART, PART_LABELS } from '../types';
import type { BuiltModel, MeshData, Vec2 } from '../types';
import { analyzePolygon, validateProfile } from '../geometry/polygon';
import { computeFit } from '../core/fit';
import { buildModel } from '../core/mesh';
import { PRESETS, type Preset } from '../core/presets';

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

function vertexKey(mesh: MeshData, i: number): string {
  return [0, 1, 2].map((k) => mesh.positions[i * 3 + k].toFixed(4)).join(',');
}

/**
 * Closedness: every directed half-edge has an equal number of opposite
 * half-edges. Positions are compared after rounding, because the mesher
 * duplicates vertices per triangle. A closed, consistently oriented surface
 * has every edge used once in each direction.
 */
export function checkClosed(mesh: MeshData): { ok: boolean; unpaired: string[] } {
  const fwd = new Map<string, number>();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const ids = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]];
    for (let e = 0; e < 3; e++) {
      const a = vertexKey(mesh, ids[e]);
      const b = vertexKey(mesh, ids[(e + 1) % 3]);
      const k = `${a}|${b}`;
      fwd.set(k, (fwd.get(k) ?? 0) + 1);
    }
  }
  const unpaired: string[] = [];
  for (const [k, count] of fwd) {
    const [a, b] = k.split('|');
    const opp = fwd.get(`${b}|${a}`) ?? 0;
    if (opp !== count) unpaired.push(`${a} ↔ ${b} (${count} vs ${opp})`);
  }
  return { ok: unpaired.length === 0, unpaired };
}

/**
 * Signed volume via the divergence theorem. For a convex polygon, the inward
 * offset at distance t has area A(t) = A - P t + K t² (K = Σ cot(θ/2)), so a
 * 45° chamfer of width w removes ∫(P t - K t²)dt = P w²/2 - K w³/3. Comparing
 * the mesh volume against that closed form proves the outward winding survived
 * chamfer clamping, i.e. no face flipped over.
 */
export function checkVolume(model: BuiltModel): { volume: number; expected: number; ok: boolean; detail: string } {
  const { positions, indices } = model.mesh;
  let vol = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t] * 3;
    const i1 = indices[t + 1] * 3;
    const i2 = indices[t + 2] * 3;
    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
    vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  const poly = model.profile;
  const P = poly.perimeter;
  const K = poly.cornerCot.reduce((a, b) => a + b, 0);
  const removed = (w: number) => (w > 0 ? (P * w * w) / 2 - (K * w * w * w) / 3 : 0);
  const expected = poly.area * model.height - removed(model.fit.upper.effective) - removed(model.fit.lower.effective);
  const diff = Math.abs(vol - expected);
  const ok = vol > 0 && diff <= Math.max(1e-3, Math.abs(expected) * 1e-6);
  return {
    volume: vol,
    expected,
    ok,
    detail: `体积 ${vol.toFixed(3)} mm³，闭合式 ${expected.toFixed(3)} mm³（差 ${diff.toFixed(3)}）`,
  };
}

export function checkNormals(mesh: MeshData, profilePoints: readonly Vec2[]): Check {
  const count = mesh.indices.length / 3;
  let bad = 0;
  for (let t = 0; t < count; t++) {
    const ids = [mesh.indices[t * 3], mesh.indices[t * 3 + 1], mesh.indices[t * 3 + 2]];
    const p = (i: number) => [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];
    const a = p(ids[0]);
    const b = p(ids[1]);
    const c = p(ids[2]);
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const area = Math.hypot(cr[0], cr[1], cr[2]) / 2;
    if (area < 1e-9) {
      bad++;
      continue;
    }
    const n = [mesh.normals[ids[0] * 3], mesh.normals[ids[0] * 3 + 1], mesh.normals[ids[0] * 3 + 2]];
    const dotNorm = (n[0] * cr[0] + n[1] * cr[1] + n[2] * cr[2]) / (2 * area);
    if (dotNorm < 0.85) bad++;
  }
  void profilePoints;
  return {
    name: 'authored normals agree with winding',
    ok: bad === 0,
    detail: bad === 0 ? `全部 ${count} 个三角形的法线与环绕方向一致` : `${bad} / ${count} 个三角形法线不一致`,
  };
}

export function checkTopology(model: BuiltModel, endTrianglesNeeded: { upperChamfer: boolean; lowerChamfer: boolean }): Check[] {
  const counts = new Map<number, number>();
  for (const p of model.mesh.parts) counts.set(p, (counts.get(p) ?? 0) + 1);
  const checks: Check[] = [];
  const label = (p: number) => PART_LABELS[p] ?? String(p);
  const expect = (p: number, min: number, why: string) => {
    const n = counts.get(p) ?? 0;
    checks.push({ name: `${label(p)} 三角形`, ok: n >= min, detail: `${n} 个${min > 0 && n < min ? `（${why}）` : ''}` });
  };
  expect(PART.upperCap, model.profile.points.length, '上盖面缺失');
  expect(PART.lowerCap, model.profile.points.length, '下盖面缺失');
  expect(PART.wall, model.profile.points.length * 2, '直边缺失');
  expect(PART.upperChamfer, endTrianglesNeeded.upperChamfer ? model.profile.points.length * 2 : 0, '上盖倒角缺失');
  expect(PART.lowerChamfer, endTrianglesNeeded.lowerChamfer ? model.profile.points.length * 2 : 0, '下盖倒角缺失');
  return checks;
}

export interface PresetCheck {
  preset: string;
  checks: Check[];
  pass: boolean;
  fitLines: string[];
}

export function runPresetChecks(preset: Preset): PresetCheck {
  const checks: Check[] = [];
  const validation = validateProfile(preset.points, {
    upperWidth: preset.upper.width,
    lowerWidth: preset.lower.width,
  });
  checks.push({
    name: '轮廓有效',
    ok: validation.ok,
    detail: validation.ok ? `最大可容纳倒角 ${validation.maxChamfer.toFixed(3)} mm` : validation.errors.map((e) => e.message).join(' / '),
  });
  if (!validation.ok) return { preset: preset.id, checks, pass: false, fitLines: [] };

  const poly = analyzePolygon(validation.points);
  const fit = computeFit(poly, preset.height, preset.upper, preset.lower);
  const model = buildModel(poly, preset.height, fit);

  const closed = checkClosed(model.mesh);
  checks.push({
    name: '网格封闭',
    ok: closed.ok,
    detail: closed.ok ? '所有半边成对出现' : `未配对半边 ${closed.unpaired.length} 条：${closed.unpaired.slice(0, 3).join('; ')}`,
  });

  const vol = checkVolume(model);
  checks.push({ name: '体积与朝外环绕', ok: vol.ok, detail: vol.detail });
  checks.push(checkNormals(model.mesh, poly.points));
  checks.push(...checkTopology(model, {
    upperChamfer: fit.upper.effective > 0,
    lowerChamfer: fit.lower.effective > 0,
  }));

  const clipped = Math.abs(model.height - preset.height) < 1e-9 ? false : true;
  checks.push({
    name: '拉伸高度保留',
    ok: !clipped,
    detail: `模型高度 ${model.height.toFixed(3)} mm（请求 ${preset.height.toFixed(3)} mm）`,
  });

  const fitLines = [
    `上盖: 请求 ${fit.upper.requested.toFixed(3)} → 实际 ${fit.upper.effective.toFixed(3)} mm${fit.upper.clamped ? '（已收窄）' : ''}`,
    `下盖: 请求 ${fit.lower.requested.toFixed(3)} → 实际 ${fit.lower.effective.toFixed(3)} mm${fit.lower.clamped ? '（已收窄）' : ''}`,
    `全轮廓每边上限 ${fit.clearanceLimit.toFixed(3)} mm，剩余直边高度 ${fit.wallBand.toFixed(3)} mm`,
  ];
  return { preset: preset.id, checks, pass: checks.every((c) => c.ok), fitLines };
}

export interface OversizedCheck {
  preset: string;
  requested: number;
  clearanceLimit: number;
  effective: number;
  ok: boolean;
  message: string;
}

/**
 * Over-sized input: ask for far more chamfer than the shortest edge allows.
 * The model must clamp below the collapse limit, keep every face outward
 * facing, stay closed, and never emit a negative-length remainder.
 */
export function runOversizedCheck(preset: Preset, multiplier = 4): OversizedCheck {
  const validation = validateProfile(preset.points);
  if (!validation.ok) {
    return {
      preset: preset.id,
      requested: 0,
      clearanceLimit: 0,
      effective: 0,
      ok: false,
      message: `轮廓本身无效，无法做超宽检查：${validation.errors[0].message}`,
    };
  }
  const poly = analyzePolygon(validation.points);
  const requested = Math.max(...poly.edgeLengths) * multiplier;
  const cfg = { width: requested, segments: 1 };
  const fit = computeFit(poly, preset.height, cfg, cfg);
  const model = buildModel(poly, preset.height, fit);
  const closed = checkClosed(model.mesh);
  const vol = checkVolume(model);
  const normals = checkNormals(model.mesh, poly.points);
  const strictlyBelow = fit.upper.effective <= fit.clearanceLimit + 1e-9;
  const positive = fit.upper.effective > 0 && fit.wallBand > 0;
  const ok = closed.ok && vol.ok && normals.ok && strictlyBelow && positive;
  return {
    preset: preset.id,
    requested,
    clearanceLimit: fit.clearanceLimit,
    effective: fit.upper.effective,
    ok,
    message: ok
      ? `请求 ${requested.toFixed(1)} mm，收窄到 ${fit.upper.effective.toFixed(3)} mm（上限 ${fit.clearanceLimit.toFixed(3)}），网格仍封闭、面未翻折`
      : `超宽输入处理失败：${[
          !strictlyBelow ? '实际宽度超过上限' : '',
          !positive ? '宽度或剩余直边为 0' : '',
          !closed.ok ? '网格不封闭' : '',
          !vol.ok ? '体积异常（可能有面翻折）' : '',
          !normals.ok ? '法线与环绕不一致' : '',
        ].filter(Boolean).join('，')}`,
  };
}

/** Run all built-in presets plus the over-sized clamp check. */
export function runAllChecks(): PresetCheck[] {
  const rows = PRESETS.map(runPresetChecks);
  for (const row of rows) {
    const preset = PRESETS.find((p) => p.id === row.preset)!;
    const oversize = runOversizedCheck(preset);
    row.checks.push({ name: '超宽倒角输入', ok: oversize.ok, detail: oversize.message });
    row.pass = row.checks.every((c) => c.ok);
  }
  return rows;
}

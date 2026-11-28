import { describe, expect, it } from 'vitest';
import { buildLathe, computeNormals } from '../src/core/lathe';
import { earcut } from '../src/core/earcut';
import { exportOBJ } from '../src/core/obj';
import { validateProfile } from '../src/core/validate';
import { PRESETS } from '../src/core/presets';
import type { LatheMeshData, ProfilePoint } from '../src/core/types';

const pt = (r: number, y: number, sharp = false): ProfilePoint => ({ r, y, sharp });

/** 圆柱剖面：外径 0.6、内径 0.5、高 1，4 个点的矩形环。 */
const CYLINDER: ProfilePoint[] = [
  pt(0.5, 0),
  pt(0.6, 0),
  pt(0.6, 1),
  pt(0.5, 1),
];

function faceNormal(mesh: LatheMeshData, faceIndex: number): [number, number, number] {
  const base = faceIndex * 3;
  const ia = mesh.indices[base] * 3;
  const ib = mesh.indices[base + 1] * 3;
  const ic = mesh.indices[base + 2] * 3;
  const p = mesh.positions;
  const ux = p[ib] - p[ia];
  const uy = p[ib + 1] - p[ia + 1];
  const uz = p[ib + 2] - p[ia + 2];
  const vx = p[ic] - p[ia];
  const vy = p[ic + 1] - p[ia + 1];
  const vz = p[ic + 2] - p[ia + 2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  return [nx / len, ny / len, nz / len];
}

function faceCentroid(mesh: LatheMeshData, faceIndex: number): [number, number, number] {
  const base = faceIndex * 3;
  let x = 0;
  let y = 0;
  let z = 0;
  for (let k = 0; k < 3; k++) {
    const vi = mesh.indices[base + k] * 3;
    x += mesh.positions[vi];
    y += mesh.positions[vi + 1];
    z += mesh.positions[vi + 2];
  }
  return [x / 3, y / 3, z / 3];
}

function faceArea(mesh: LatheMeshData, faceIndex: number): number {
  const base = faceIndex * 3;
  const ia = mesh.indices[base] * 3;
  const ib = mesh.indices[base + 1] * 3;
  const ic = mesh.indices[base + 2] * 3;
  const p = mesh.positions;
  const ux = p[ib] - p[ia];
  const uy = p[ib + 1] - p[ia + 1];
  const uz = p[ib + 2] - p[ia + 2];
  const vx = p[ic] - p[ia];
  const vy = p[ic + 1] - p[ia + 1];
  const vz = p[ic + 2] - p[ia + 2];
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
}

describe('earcut', () => {
  it('矩形切成两个 CCW 三角形', () => {
    const tris = earcut([
      { r: 0, y: 0 },
      { r: 1, y: 0 },
      { r: 1, y: 1 },
      { r: 0, y: 1 },
    ]);
    expect(tris).toHaveLength(2);
    for (const [a, b, c] of tris) {
      const pts = [
        { r: 0, y: 0 },
        { r: 1, y: 0 },
        { r: 1, y: 1 },
        { r: 0, y: 1 },
      ];
      const cross =
        (pts[b].r - pts[a].r) * (pts[c].y - pts[a].y) -
        (pts[b].y - pts[a].y) * (pts[c].r - pts[a].r);
      expect(cross).toBeGreaterThan(0);
    }
  });

  it('含共线点的多边形仍能完整三角化', () => {
    const tris = earcut([
      { r: 0, y: 0 },
      { r: 0.5, y: 0 },
      { r: 1, y: 0 },
      { r: 1, y: 1 },
      { r: 0, y: 1 },
    ]);
    const used = new Set(tris.flat());
    expect(used.size).toBe(5);
  });
});

describe('buildLathe — 整圈圆柱（封口与面朝向）', () => {
  const SEG = 24;
  const mesh = buildLathe(CYLINDER, { radialSegments: SEG, sweepDegrees: 360 });

  it('面数与顶点数符合环带公式，无切口面', () => {
    expect(mesh.partial).toBe(false);
    expect(mesh.faceCount).toBe(4 * 2 * SEG); // 4 条边，每条 2S 个三角形
    expect(mesh.vertexCount).toBe(4 * SEG); // 每点一圈，共享
  });

  it('所有面都是单位法线、没有退化面', () => {
    for (let f = 0; f < mesh.faceCount; f++) {
      expect(faceArea(mesh, f)).toBeGreaterThan(1e-9);
    }
    for (let i = 0; i < mesh.normals.length; i += 3) {
      const len = Math.hypot(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]);
      expect(len).toBeGreaterThan(1 - 1e-6);
      expect(Number.isFinite(len)).toBe(true);
    }
  });

  it('外壁法线朝外（+径向）', () => {
    for (let f = 0; f < mesh.faceCount; f++) {
      const [cx, , cz] = faceCentroid(mesh, f);
      const r = Math.hypot(cx, cz);
      if (r > 0.595) {
        const [nx, , nz] = faceNormal(mesh, f);
        const dot = (nx * cx + nz * cz) / r;
        // 质心落在面片内部，与径向有半个扇区的夹角，cos(2π/24)≈0.991。
        expect(dot).toBeGreaterThan(0.99);
      }
    }
  });

  it('内壁法线朝内（-径向）', () => {
    for (let f = 0; f < mesh.faceCount; f++) {
      const [cx, cy, cz] = faceCentroid(mesh, f);
      const r = Math.hypot(cx, cz);
      if (r < 0.505 && cy > 1e-4 && cy < 1 - 1e-4) {
        const [nx, , nz] = faceNormal(mesh, f);
        const dot = (nx * cx + nz * cz) / r;
        expect(dot).toBeLessThan(-0.99);
      }
    }
  });

  it('底面向下、杯口顶面向上', () => {
    for (let f = 0; f < mesh.faceCount; f++) {
      const [, cy] = faceCentroid(mesh, f);
      const [, ny] = faceNormal(mesh, f);
      if (cy < 1e-4) expect(ny).toBeLessThan(-(1 - 1e-9));
      if (cy > 1 - 1e-4) expect(ny).toBeGreaterThan(1 - 1e-9);
    }
  });

  it('法线按顶点平均且为单位向量', () => {
    const recomputed = computeNormals(mesh.positions, mesh.indices);
    expect(recomputed).toEqual(mesh.normals);
  });
});

describe('buildLathe — 半圈/指定角度（两侧切口）', () => {
  const SEG = 16;
  const SWEEP = 180;
  const mesh = buildLathe(CYLINDER, { radialSegments: SEG, sweepDegrees: SWEEP });

  it('partial 标记、顶点/面数含两张切口', () => {
    expect(mesh.partial).toBe(true);
    // 曲面：4 边 × 2S；切口：两端各 n-2 = 2 个三角形。
    expect(mesh.faceCount).toBe(4 * 2 * SEG + 2 * 2);
    // 每圈 S+1 站；切口各 4 个独立顶点。
    expect(mesh.vertexCount).toBe(4 * (SEG + 1) + 2 * 4);
  });

  it('起始切口朝 -θ 方向、末端切口朝 +θ 方向', () => {
    // 扫掠 180°：起始端面 θ=0，外侧 -eφ = -z；末端 θ=π，外侧 +eφ = -z。
    // 两端外侧在世界坐标里都指向 -z，用质心方位角区分端面，再核对法线方向。
    const endTheta = (SWEEP * Math.PI) / 180;
    let startChecked = 0;
    let endChecked = 0;
    for (let f = 0; f < mesh.faceCount; f++) {
      const [cx, , cz] = faceCentroid(mesh, f);
      const theta = Math.atan2(cz, cx);
      const n = faceNormal(mesh, f);
      const atStart = Math.abs(theta) <= 1e-6;
      const atEnd =
        Math.abs(theta - endTheta) <= 1e-6 ||
        Math.abs(theta + 2 * Math.PI - endTheta) <= 1e-6;
      if (!atStart && !atEnd) continue;
      expect(n[2]).toBeLessThan(-0.99);
      if (atStart) startChecked++;
      else endChecked++;
    }
    expect(startChecked).toBe(2);
    expect(endChecked).toBe(2);
  });

  it('切回整圈后不残留任何切口面或重合顶点', () => {
    const full = buildLathe(CYLINDER, { radialSegments: SEG, sweepDegrees: 360 });
    expect(full.faceCount).toBe(4 * 2 * SEG);
    // 整圈每圈顶点恰好 S 个：没有 θ=0 的第二份拷贝。
    expect(full.vertexCount).toBe(4 * SEG);
    // 位置去重后顶点数不变（轴点/接缝没有重复顶点）。
    const keys = new Set<string>();
    for (let i = 0; i < full.positions.length; i += 3) {
      keys.add(
        `${full.positions[i].toFixed(5)},${full.positions[i + 1].toFixed(5)},${full.positions[
          i + 2
        ].toFixed(5)}`,
      );
    }
    expect(keys.size).toBe(full.vertexCount);
  });

  it('任意指定角度（如 225°）同样封闭且无退化面，且切口朝向正确', () => {
    const m = buildLathe(CYLINDER, { radialSegments: 12, sweepDegrees: 225 });
    for (let f = 0; f < m.faceCount; f++) {
      expect(faceArea(m, f)).toBeGreaterThan(1e-9);
    }
    expect(m.faceCount).toBe(4 * 2 * 12 + 2 * 2);

    // 末尾 2·(n-2)=4 个面就是两张切口（n=4），按质心方位角归属端面，
    // 再用法线与该端面外侧方向的点积核对朝向。
    const endTheta = (225 * Math.PI) / 180;
    const endEPhi: [number, number, number] = [-Math.sin(endTheta), 0, Math.cos(endTheta)];
    let start = 0;
    let end = 0;
    for (let f = m.faceCount - 4; f < m.faceCount; f++) {
      const [cx, , cz] = faceCentroid(m, f);
      const theta = Math.atan2(cz, cx);
      const n = faceNormal(m, f);
      if (Math.abs(theta) <= 1e-6) {
        expect(-n[2]).toBeGreaterThan(0.99); // 起始外侧 -eφ(0) = -z
        start++;
      } else {
        const dot = n[0] * endEPhi[0] + n[2] * endEPhi[2];
        expect(dot).toBeGreaterThan(0.99); // 末端外侧 +eφ(θ)
        end++;
      }
    }
    expect(start).toBe(2);
    expect(end).toBe(2);
  });
});

describe('buildLathe — 零半径尖点', () => {
  const tip = PRESETS.find((p) => p.id === 'tip-bowl')!;

  it('轴上点退化为单顶点，且不产生零面积面', () => {
    const mesh = buildLathe(tip.points, { radialSegments: 20, sweepDegrees: 360 });
    const axisVertices: number[] = [];
    for (let v = 0; v < mesh.vertexCount; v++) {
      const i = v * 3;
      if (Math.hypot(mesh.positions[i], mesh.positions[i + 2]) < 1e-9) {
        axisVertices.push(v);
      }
    }
    expect(axisVertices.length).toBeGreaterThanOrEqual(2);
    for (let f = 0; f < mesh.faceCount; f++) {
      expect(faceArea(mesh, f)).toBeGreaterThan(1e-9);
    }
    // 尖点处法线必须有限（不是 NaN/零向量）。
    for (const v of axisVertices) {
      const i = v * 3;
      for (let k = 0; k < 3; k++) expect(Number.isFinite(mesh.normals[i + k])).toBe(true);
    }
  });

  it('半圈尖点碗两侧切口仍为合法三角形', () => {
    const mesh = buildLathe(tip.points, { radialSegments: 18, sweepDegrees: 200 });
    for (let f = 0; f < mesh.faceCount; f++) {
      expect(faceArea(mesh, f)).toBeGreaterThan(1e-9);
    }
    // 耳切对含 r=0 顶点的多边形产出的三角形数 = n - 2。
    const capFaces = 2 * (tip.points.length - 2);
    expect(mesh.faceCount).toBeGreaterThan(capFaces);
  });
});

describe('buildLathe — 内壁折角杯', () => {
  const crease = PRESETS.find((p) => p.id === 'crease-cup')!;

  it('sharp 点处顶点分裂，出现两组同位置不同法线的顶点', () => {
    const mesh = buildLathe(crease.points, { radialSegments: 16, sweepDegrees: 360 });
    const sharpIndex = crease.points.findIndex((p) => p.sharp);
    expect(sharpIndex).toBeGreaterThanOrEqual(0);
    const target = crease.points[sharpIndex];

    // 找到该剖面点对应的所有三维顶点（同 r、同 y 的两圈）。
    const groups: number[] = [];
    for (let v = 0; v < mesh.vertexCount; v++) {
      const i = v * 3;
      const r = Math.hypot(mesh.positions[i], mesh.positions[i + 2]);
      if (Math.abs(r - target.r) < 1e-9 && Math.abs(mesh.positions[i + 1] - target.y) < 1e-9) {
        groups.push(v);
      }
    }
    expect(groups.length).toBe(2 * 16); // 两圈，每圈 16 个

    // 同一方位上的两个顶点位置相同、法线不同（棱线断开）。
    const a = groups[0] * 3;
    const b = groups[16] * 3;
    expect(Math.hypot(
      mesh.positions[a] - mesh.positions[b],
      mesh.positions[a + 1] - mesh.positions[b + 1],
      mesh.positions[a + 2] - mesh.positions[b + 2],
    )).toBeLessThan(1e-9);
    expect(Math.hypot(
      mesh.normals[a] - mesh.normals[b],
      mesh.normals[a + 1] - mesh.normals[b + 1],
      mesh.normals[a + 2] - mesh.normals[b + 2],
    )).toBeGreaterThan(1e-4);
  });
});

describe('OBJ 导出', () => {
  const mesh = buildLathe(CYLINDER, { radialSegments: 10, sweepDegrees: 180 });
  const obj = exportOBJ(mesh, 'test-cup');

  it('顶点/面数与网格一致，索引 1 基且带法线', () => {
    const lines = obj.trim().split('\n');
    const vCount = lines.filter((l) => l.startsWith('v ')).length;
    const vnCount = lines.filter((l) => l.startsWith('vn ')).length;
    const fLines = lines.filter((l) => l.startsWith('f '));
    expect(vCount).toBe(mesh.vertexCount);
    expect(vnCount).toBe(mesh.vertexCount);
    expect(fLines).toHaveLength(mesh.faceCount);

    for (const f of fLines) {
      const refs = f.slice(2).split(' ');
      expect(refs).toHaveLength(3);
      for (const ref of refs) {
        const [vi, ni] = ref.split('//').map(Number);
        expect(vi).toBeGreaterThanOrEqual(1);
        expect(vi).toBeLessThanOrEqual(mesh.vertexCount);
        expect(ni).toBe(vi);
      }
    }
    expect(obj).toContain('o test-cup');
    expect(obj).toContain(`vertices: ${mesh.vertexCount}`);
  });
});

describe('validateProfile — 问题剖面定位', () => {
  it('所有程序样杯都是有效剖面', () => {
    for (const preset of PRESETS) {
      const result = validateProfile(preset.points);
      expect(result.valid, preset.id).toBe(true);
      expect(result.issues).toHaveLength(0);
    }
  });

  it('负半径（穿过轴线）被标出且定位到边', () => {
    const bad: ProfilePoint[] = [
      pt(0.5, 0),
      pt(-0.2, 0.2),
      pt(0.6, 1),
      pt(0.4, 1),
    ];
    const result = validateProfile(bad);
    expect(result.valid).toBe(false);
    expect(result.issues.some((i) => i.kind === 'negative-radius')).toBe(true);
    expect(result.badEdges.size).toBeGreaterThan(0);
  });

  it('自相交被标出并给出两条边', () => {
    // 蝴蝶结式自交矩形。
    const bad: ProfilePoint[] = [
      pt(0.1, 0),
      pt(0.9, 1),
      pt(0.9, 0),
      pt(0.1, 1),
    ];
    const result = validateProfile(bad);
    const issue = result.issues.find((i) => i.kind === 'self-intersection');
    expect(issue).toBeDefined();
    expect(issue!.edges).toHaveLength(2);
  });

  it('零厚度（点重合）被标出', () => {
    const bad: ProfilePoint[] = [
      pt(0.5, 0),
      pt(0.6, 0),
      pt(0.6, 1),
      pt(0.6, 1), // 与上一点重合
      pt(0.5, 1),
    ];
    const result = validateProfile(bad);
    expect(result.issues.some((i) => i.kind === 'duplicate-point')).toBe(true);
  });

  it('顺时针点序被识别为方向错误', () => {
    const reversed = [...CYLINDER].reverse();
    const result = validateProfile(reversed);
    expect(result.issues.some((i) => i.kind === 'wrong-winding')).toBe(true);
  });

  it('修复后重新校验通过（上次错误不残留）', () => {
    const bad: ProfilePoint[] = [
      pt(0.5, 0),
      pt(-0.6, 0),
      pt(0.6, 1),
      pt(0.5, 1),
    ];
    expect(validateProfile(bad).valid).toBe(false);
    const fixed: ProfilePoint[] = bad.map((p) => ({ ...p, r: Math.abs(p.r) }));
    const result = validateProfile(fixed);
    expect(result.valid).toBe(true);
    expect(result.badEdges.size).toBe(0);
    // 修复后的网格是全新构建，面数符合预期。
    const mesh = buildLathe(fixed, { radialSegments: 12, sweepDegrees: 360 });
    expect(mesh.faceCount).toBe(4 * 2 * 12);
  });
});

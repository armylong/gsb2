import type { LatheMeshData, LatheOptions, ProfilePoint } from './types';
import { earcut } from './earcut';

const AXIS_EPS = 1e-7;

function onAxis(p: ProfilePoint): boolean {
  return Math.abs(p.r) <= AXIS_EPS;
}

/**
 * 由闭合剖面车削出真实网格。
 *
 * 坐标约定：y 轴为旋转轴，剖面在 r-y 半平面；
 * 三维映射 x = r cosθ，z = r sinθ（柱坐标基 er × eφ = ey，右手系）。
 * 剖面必须为逆时针（validateProfile 已保证），本函数生成的面全部朝向材料外侧。
 *
 * 关键点：
 * - sharp 点进入/离开的两圈不共享顶点 -> computeVertexNormals 得到硬棱；
 *   普通点共享环 -> 平滑着色。
 * - r = 0 的环退化成轴上单个顶点，四边形退化为三角形，不产生零面积面。
 * - 扫掠 < 360° 时，两侧切口用耳切三角化封上，且切口使用独立顶点，
 *   法线保持水平、不与曲面混合。
 */
export function buildLathe(
  profile: ProfilePoint[],
  options: LatheOptions,
): LatheMeshData {
  const seg = Math.max(3, Math.floor(options.radialSegments));
  const sweep = Math.min(360, Math.max(0, options.sweepDegrees));
  const full = sweep >= 360 - 1e-9;
  const partial = !full;

  const positions: number[] = [];
  const indices: number[] = [];
  const n = profile.length;

  const pushVertex = (r: number, y: number, theta: number): number => {
    const idx = positions.length / 3;
    positions.push(r * Math.cos(theta), y, r * Math.sin(theta));
    return idx;
  };

  /** 非 sharp 点的规范环（懒构造、按点索引缓存）；轴上退化为单顶点。 */
  const canonicalRing = new Map<number, number[]>();
  const makeRing = (pointIndex: number, fresh: boolean): number[] => {
    const p = profile[pointIndex];
    if (onAxis(p)) {
      if (!p.sharp && !fresh && canonicalRing.has(pointIndex)) {
        return canonicalRing.get(pointIndex)!;
      }
      const v = pushVertex(0, p.y, 0);
      if (!p.sharp && !fresh) canonicalRing.set(pointIndex, [v]);
      return [v];
    }
    const stations = full ? seg : seg + 1;
    const ring: number[] = [];
    for (let s = 0; s < stations; s++) {
      const theta = full
        ? (2 * Math.PI * s) / seg
        : (sweep * Math.PI * s) / (180 * seg);
      ring.push(pushVertex(p.r, p.y, theta));
    }
    if (!fresh) canonicalRing.set(pointIndex, ring);
    return ring;
  };
  const getCanonical = (j: number): number[] => {
    const cached = canonicalRing.get(j);
    return cached ?? makeRing(j, false);
  };

  // 每条边的起始/结束环：sharp 点两侧各持一份同位置环，普通点共享。
  const startRing: number[][] = new Array(n);
  const endRing: number[][] = new Array(n);
  for (let i = 0; i < n; i++) {
    const k = (i + 1) % n;
    startRing[i] =
      i === 0 || !profile[i].sharp ? getCanonical(i) : makeRing(i, true);

    const closeToFirst = k === 0;
    if (closeToFirst && !profile[0].sharp) {
      endRing[i] = getCanonical(0);
    } else if (profile[k].sharp) {
      endRing[i] = makeRing(k, true);
    } else {
      endRing[i] = getCanonical(k);
    }
  }

  // ---- 曲面（剖面边 × 圆周方向）----
  for (let i = 0; i < n; i++) {
    const A = startRing[i];
    const B = endRing[i];

    if (A.length === 1 && B.length === 1) continue; // 轴到轴：零面积，丢弃。

    if (A.length === 1) {
      // 起始点在轴上：每段一个三角形 (a, B[s], B[s+1])，朝向材料外侧。
      const a = A[0];
      for (let s = 0; s < seg; s++) {
        const sNext = full ? (s + 1) % seg : s + 1;
        indices.push(a, B[s], B[sNext]);
      }
    } else if (B.length === 1) {
      // 结束点在轴上：(A[s+1], A[s], b)。
      const b = B[0];
      for (let s = 0; s < seg; s++) {
        const sNext = full ? (s + 1) % seg : s + 1;
        indices.push(A[sNext], A[s], b);
      }
    } else {
      // 常规四边形环带，拆两个三角形，朝向材料外侧。
      for (let s = 0; s < seg; s++) {
        const sNext = full ? (s + 1) % seg : s + 1;
        indices.push(A[sNext], A[s], B[sNext]);
        indices.push(A[s], B[s], B[sNext]);
      }
    }
  }

  // ---- 两侧切口（仅不完整一圈）----
  if (partial) {
    const tris = earcut(profile.map((p) => ({ r: p.r, y: p.y })));
    const startCap: number[] = [];
    const endCap: number[] = [];
    const endTheta = (sweep * Math.PI) / 180;
    for (const p of profile) {
      // 切口顶点独立于曲面，保证切口法线不被圆周方向平均。
      startCap.push(pushVertex(p.r, p.y, 0));
      endCap.push(pushVertex(p.r, p.y, endTheta));
    }
    for (const [i, j, k] of tris) {
      // 实测（右手柱坐标 er×eφ=ey）：剖面 CCW 绕序在 θ=0 平面朝向 +eφ。
      // 起始切口外侧是 -eφ -> 反转；末端切口外侧是 +eφ -> 保持 CCW。
      indices.push(startCap[i], startCap[k], startCap[j]);
      indices.push(endCap[i], endCap[j], endCap[k]);
    }
  }

  const normals = computeNormals(positions, indices);

  return {
    positions,
    normals,
    indices,
    vertexCount: positions.length / 3,
    faceCount: indices.length / 3,
    partial,
  };
}

/** 按面累加、按顶点平均的法线计算（索引拓扑，硬折角处因顶点分裂自然断开）。 */
export function computeNormals(
  positions: number[],
  indices: number[],
): number[] {
  const vertexCount = positions.length / 3;
  const normals = new Array<number>(vertexCount * 3).fill(0);

  for (let f = 0; f < indices.length; f += 3) {
    const ia = indices[f] * 3;
    const ib = indices[f + 1] * 3;
    const ic = indices[f + 2] * 3;

    const ux = positions[ib] - positions[ia];
    const uy = positions[ib + 1] - positions[ia + 1];
    const uz = positions[ib + 2] - positions[ia + 2];
    const vx = positions[ic] - positions[ia];
    const vy = positions[ic + 1] - positions[ia + 1];
    const vz = positions[ic + 2] - positions[ia + 2];

    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;

    for (const vi of [ia, ib, ic]) {
      normals[vi] += nx;
      normals[vi + 1] += ny;
      normals[vi + 2] += nz;
    }
  }

  for (let v = 0; v < vertexCount; v++) {
    const i = v * 3;
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    if (len > 1e-12) {
      normals[i] /= len;
      normals[i + 1] /= len;
      normals[i + 2] /= len;
    }
  }
  return normals;
}

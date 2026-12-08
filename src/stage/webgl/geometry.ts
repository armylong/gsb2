// 程序化几何：圆角厚试片（带倒角的圆角矩形扫掠体）、光球、全屏三角、阴影平面。
// 全部返回普通顶点数据，由 renderer 上传为 WebGL 网格。

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  tangents: Float32Array;
  indices: Uint32Array;
}

interface OutlinePoint {
  x: number;
  y: number;
  nx: number;
  ny: number;
  tx: number;
  ty: number;
  u: number;
}

interface OutlineOptions {
  halfW: number;
  halfH: number;
  radius: number;
  edgeSteps?: number;
  arcSteps?: number;
}

/** 生成逆时针圆角矩形轮廓（不含闭合重复点），附带外法向、周长切向与周长 UV */
function buildOutline(opts: OutlineOptions): OutlinePoint[] {
  const { halfW: hw, halfH: hh, radius: r } = opts;
  const edgeSteps = opts.edgeSteps ?? 6;
  const arcSteps = opts.arcSteps ?? 14;
  const pts: Array<Omit<OutlinePoint, 'u'>> = [];

  const push = (
    x: number, y: number,
    nx: number, ny: number,
    tx: number, ty: number,
  ): void => {
    pts.push({ x, y, nx, ny, tx, ty });
  };
  const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

  // 1) 右边：下 → 上
  for (let i = 0; i < edgeSteps; i++) {
    const t = i / edgeSteps;
    push(hw, lerp(-(hh - r), hh - r, t), 1, 0, 0, 1);
  }
  // 2) 右上圆角 0° → 90°
  {
    const cx = hw - r;
    const cy = hh - r;
    for (let i = 0; i < arcSteps; i++) {
      const a = (i / arcSteps) * (Math.PI / 2);
      push(cx + r * Math.cos(a), cy + r * Math.sin(a), Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a));
    }
  }
  // 3) 上边：右 → 左
  for (let i = 0; i < edgeSteps; i++) {
    const t = i / edgeSteps;
    push(lerp(hw - r, -(hw - r), t), hh, 0, 1, -1, 0);
  }
  // 4) 左上圆角 90° → 180°
  {
    const cx = -(hw - r);
    const cy = hh - r;
    for (let i = 0; i < arcSteps; i++) {
      const a = Math.PI / 2 + (i / arcSteps) * (Math.PI / 2);
      push(cx + r * Math.cos(a), cy + r * Math.sin(a), Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a));
    }
  }
  // 5) 左边：上 → 下
  for (let i = 0; i < edgeSteps; i++) {
    const t = i / edgeSteps;
    push(-hw, lerp(hh - r, -(hh - r), t), -1, 0, 0, -1);
  }
  // 6) 左下圆角 180° → 270°
  {
    const cx = -(hw - r);
    const cy = -(hh - r);
    for (let i = 0; i < arcSteps; i++) {
      const a = Math.PI + (i / arcSteps) * (Math.PI / 2);
      push(cx + r * Math.cos(a), cy + r * Math.sin(a), Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a));
    }
  }
  // 7) 下边：左 → 右
  for (let i = 0; i < edgeSteps; i++) {
    const t = i / edgeSteps;
    push(lerp(-(hw - r), hw - r, t), -hh, 0, -1, 1, 0);
  }
  // 8) 右下圆角 270° → 360°
  {
    const cx = hw - r;
    const cy = -(hh - r);
    for (let i = 0; i < arcSteps; i++) {
      const a = (3 * Math.PI) / 2 + (i / arcSteps) * (Math.PI / 2);
      push(cx + r * Math.cos(a), cy + r * Math.sin(a), Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a));
    }
  }

  // 周长累计（含末点到首点的闭合段）
  const n = pts.length;
  const cum = new Float64Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    cum[i] = total;
    total += Math.hypot(q.x - p.x, q.y - p.y);
  }
  return pts.map((p, i) => ({ ...p, u: total > 0 ? cum[i] / total : 0 }));
}

/**
 * 圆角厚试片：
 * 尺寸 2.70 × 2.00 × 0.24，圆角半径 0.24，前后各一道 0.06 的 45° 倒角。
 * 前面为平面盖（法线 +Z），侧面/倒角按轮廓扫掠并解析计算外法线。
 */
export function createCouponMesh(): MeshData {
  const halfW = 1.35;
  const halfH = 1.0;
  const radius = 0.24;
  const thickness = 0.24;
  const bevel = 0.06;

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const tangents: number[] = [];
  const indices: number[] = [];

  const addVertex = (
    x: number, y: number, z: number,
    nx: number, ny: number, nz: number,
    u: number, v: number,
    tx: number, ty: number, tz: number,
  ): number => {
    const idx = positions.length / 3;
    positions.push(x, y, z);
    normals.push(nx, ny, nz);
    uvs.push(u, v);
    tangents.push(tx, ty, tz);
    return idx;
  };

  // 四个轮廓环：(内缩量 d, z)
  const rings = [
    { d: bevel, z: thickness / 2 },
    { d: 0, z: thickness / 2 - bevel },
    { d: 0, z: -thickness / 2 + bevel },
    { d: bevel, z: -thickness / 2 },
  ];
  const outlines = rings.map((ring) =>
    buildOutline({
      halfW: halfW - ring.d,
      halfH: halfH - ring.d,
      radius: Math.max(0.02, radius - ring.d),
    }),
  );
  const N = outlines[0].length;

  // 三个扫掠条带：R0-R1（前倒角）、R1-R2（侧壁）、R2-R3（后倒角）
  for (let s = 0; s < 3; s++) {
    const A = rings[s];
    const B = rings[s + 1];
    const oa = outlines[s];
    const ob = outlines[s + 1];
    const dd = B.d - A.d;
    const dz = B.z - A.z;
    const rowA: number[] = [];
    const rowB: number[] = [];
    for (let j = 0; j < N; j++) {
      const pa = oa[j];
      const pb = ob[j];
      // 剖面方向 = 内缩变化带来的位移 + z 位移
      let px = -dd * pa.nx;
      let py = -dd * pa.ny;
      let pz = dz;
      const pl = Math.hypot(px, py, pz) || 1;
      px /= pl; py /= pl; pz /= pl;
      // 外法线 = cross(剖面方向, 周长切向)
      const tx = pa.tx;
      const ty = pa.ty;
      let nx = py * 0 - pz * ty;
      let ny = pz * tx - px * 0;
      let nz = px * ty - py * tx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;

      rowA.push(addVertex(pa.x, pa.y, A.z, nx, ny, nz, pa.u, 0, tx, ty, 0));
      rowB.push(addVertex(pb.x, pb.y, B.z, nx, ny, nz, pb.u, 1, tx, ty, 0));
    }
    for (let j = 0; j < N; j++) {
      const j1 = (j + 1) % N;
      const a0 = rowA[j];
      const a1 = rowA[j1];
      const b0 = rowB[j];
      const b1 = rowB[j1];
      indices.push(a0, b0, b1, a0, b1, a1);
    }
  }

  // 前盖（R0 轮廓，法线 +Z）
  {
    const ring = outlines[0];
    const capCenter = addVertex(0, 0, thickness / 2, 0, 0, 1, 0.5, 0.5, 1, 0, 0);
    const ringIdx: number[] = [];
    const insetW = halfW - bevel;
    const insetH = halfH - bevel;
    for (const p of ring) {
      ringIdx.push(
        addVertex(
          p.x, p.y, thickness / 2,
          0, 0, 1,
          p.x / (2 * insetW) + 0.5, p.y / (2 * insetH) + 0.5,
          1, 0, 0,
        ),
      );
    }
    for (let j = 0; j < N; j++) {
      indices.push(capCenter, ringIdx[j], ringIdx[(j + 1) % N]);
    }
  }

  // 后盖（R3 轮廓，法线 -Z，绕序反转）
  {
    const ring = outlines[3];
    const capCenter = addVertex(0, 0, -thickness / 2, 0, 0, -1, 0.5, 0.5, 1, 0, 0);
    const ringIdx: number[] = [];
    const insetW = halfW - bevel;
    const insetH = halfH - bevel;
    for (const p of ring) {
      ringIdx.push(
        addVertex(
          p.x, p.y, -thickness / 2,
          0, 0, -1,
          p.x / (2 * insetW) + 0.5, p.y / (2 * insetH) + 0.5,
          1, 0, 0,
        ),
      );
    }
    for (let j = 0; j < N; j++) {
      indices.push(capCenter, ringIdx[(j + 1) % N], ringIdx[j]);
    }
  }

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    tangents: new Float32Array(tangents),
    indices: new Uint32Array(indices),
  };
}

/** UV 球（光源核心 / 辉光壳） */
export function createSphereMesh(radius = 1, segX = 32, segY = 20): MeshData {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const tangents: number[] = [];
  const indices: number[] = [];
  for (let y = 0; y <= segY; y++) {
    const v = y / segY;
    const theta = v * Math.PI;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    for (let x = 0; x <= segX; x++) {
      const u = x / segX;
      const phi = u * Math.PI * 2;
      const nx = sinT * Math.cos(phi);
      const ny = cosT;
      const nz = sinT * Math.sin(phi);
      positions.push(nx * radius, ny * radius, nz * radius);
      normals.push(nx, ny, nz);
      uvs.push(u, 1 - v);
      tangents.push(-Math.sin(phi), 0, Math.cos(phi));
    }
  }
  const row = segX + 1;
  for (let y = 0; y < segY; y++) {
    for (let x = 0; x < segX; x++) {
      const a = y * row + x;
      const b = a + row;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    tangents: new Float32Array(tangents),
    indices: new Uint32Array(indices),
  };
}

/** 单位平面（阴影贴片），位于 XY，配合模型矩阵旋转到 XZ 地面 */
export function createQuadMesh(): MeshData {
  return {
    positions: new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    tangents: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
}

/** 全屏三角形（背景） */
export function createFullscreenTriangle(): MeshData {
  return {
    positions: new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 2, 0, 0, 2]),
    tangents: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]),
    indices: new Uint32Array([0, 1, 2]),
  };
}

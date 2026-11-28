import * as THREE from 'three';

/**
 * 物理模型说明（本项目唯一的光学模型）
 * -----------------------------------
 * 只做「光沿直线传播 + Beer–Lambert 吸收」，不做折射、反射、菲涅耳、色散：
 *
 *   对每个颜色通道 c ∈ {r,g,b}：
 *     σ_c = -ln(T_c) / dRef          （吸收系数，由参考厚度上的目标透过率反推）
 *     光线在材料内实际走过长度 L 后：
 *     T_c(L) = exp(-σ_c · L)
 *
 * 多片样板沿同一条观察线串联时总透过率为各片透过率之积：
 *     T_total = Π exp(-σ_i · L_i) = exp(-Σ σ_i · L_i)
 * 乘法可交换 ⇒ 覆盖范围相同、各段长度相同时，交换前后顺序读数不变。
 *
 * 光线与有厚度的 AABB 求交，斜看 / 边缘擦边 / 眼点在材料内部
 * 都由同一个 ray-box 求交自然处理（t0<0<t1 表示起点在盒内）。
 */

export const MAX_SLABS = 4;

export interface SlabConfig {
  id: string;
  name: string;
  enabled: boolean;
  /** sRGB 十六进制颜色，代表「参考厚度上的滤色」 */
  color: string;
  /** 参考厚度（世界单位） */
  dRef: number;
  /** 参考厚度上的目标透过率（0–1，sRGB 取色器对应的线性值反推） */
  strength: number;
  /** 实际厚度（世界单位），沿局部 Y 轴 */
  thickness: number;
  width: number;
  depth: number;
  /** 样板锚点（几何中心） */
  anchor: THREE.Object3D;
  /** 每通道线性吸收系数，由 color/strength/dRef 计算 */
  sigma: THREE.Vector3;
}

export interface SlabSegment {
  slabId: string;
  slabName: string;
  /** 入口点（世界坐标） */
  enter: THREE.Vector3;
  /** 出口点（世界坐标） */
  exit: THREE.Vector3;
  /** 该段在材料内的实际路径长度；眼点在材料内时从眼点起算 */
  length: number;
  /** 该段三通道透过率（线性） */
  transmittance: THREE.Vector3;
  /** true 表示观察起点在该样板内部，enter 即眼点 */
  eyeInside: boolean;
}

export interface TraceResult {
  /** 按光线先后排序的穿材料段 */
  segments: SlabSegment[];
  /** 总透过率（线性，三通道） */
  totalTransmittance: THREE.Vector3;
  /** 光线与底板 y=0 的交点；未命中底板为 null（如向上看） */
  floorHit: THREE.Vector3 | null;
  /** 从眼点到底板（或最后出口）的传播距离 */
  tracedDistance: number;
  /** 未穿过任何材料（取样点保留底板原样） */
  missesAllSlabs: boolean;
  /** 最终线性颜色：底板色 × 总透过率 */
  colorLinear: THREE.Vector3;
  /** 最终 sRGB 0–255 颜色，便于与画布像素核对 */
  colorSRGB: THREE.Vector3;
}

const _tmpOrigin = new THREE.Vector3();
const _tmpDir = new THREE.Vector3();
const _tmpInv = new THREE.Matrix4();

/** 线性 RGB（0–1）→ sRGB（0–1），与 GLSL 端严格一致 */
export function linearToSRGB(c: number): number {
  if (c <= 0.0) return 0.0;
  if (c >= 1.0) return 1.0;
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1.0 / 2.4) - 0.055;
}

/** sRGB（0–1）→ 线性 RGB（0–1） */
export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * 由颜色和吸收强度计算三通道吸收系数。
 * strength = 参考厚度 dRef 上的透过率（线性）。
 */
export function computeSigma(hexColor: string, strength: number, dRef: number): THREE.Vector3 {
  const c = new THREE.Color(hexColor); // THREE.Color 默认按 sRGB 工作，.r/.g/.b 已转线性
  const t = THREE.MathUtils.clamp(strength, 1e-4, 1);
  const k = -Math.log(t) / Math.max(dRef, 1e-6);
  // 完全透过的通道（颜色为 1）σ = 0；颜色越暗吸收越强
  return new THREE.Vector3(
    k * (1 - c.r),
    k * (1 - c.g),
    k * (1 - c.b),
  );
}

interface RawHit {
  t0: number;
  t1: number;
}

/**
 * 射线（局部空间，盒以原点为中心、half 为半尺寸）与 AABB 求交。
 * 返回 null 表示不相交；t0 可能为负（起点在盒内）。
 */
function rayAABB(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  hx: number, hy: number, hz: number,
): RawHit | null {
  let t0 = -Infinity;
  let t1 = Infinity;

  const axes: Array<[number, number, number]> = [
    [ox, dx, hx],
    [oy, dy, hy],
    [oz, dz, hz],
  ];

  for (const [o, d, h] of axes) {
    if (Math.abs(d) < 1e-10) {
      // 平行于该轴：起点必须在板内
      if (o < -h || o > h) return null;
      continue;
    }
    let ta = (-h - o) / d;
    let tb = (h - o) / d;
    if (ta > tb) {
      const tmp = ta;
      ta = tb;
      tb = tmp;
    }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1) return null;
  }

  if (t1 <= 0) return null; // 盒子完全在眼点后方
  return { t0, t1 };
}

/** 明暗格底板颜色（线性），与着色器同一公式 */
export function checkerColor(p: THREE.Vector3, scale = 1): THREE.Vector3 {
  const x = Math.floor(p.x * scale);
  const z = Math.floor(p.z * scale);
  const dark = (x + z) % 2 !== 0;
  return dark
    ? new THREE.Vector3(0.32, 0.33, 0.35)
    : new THREE.Vector3(0.82, 0.83, 0.85);
}

/**
 * 沿观察线做完整追踪。
 * @param eye       观察起点（世界坐标）
 * @param direction 观察方向（需归一化）
 * @param slabs     场景中的样板
 * @returns         分段长度、总透过率与最终颜色
 */
export function traceRay(
  eye: THREE.Vector3,
  direction: THREE.Vector3,
  slabs: SlabConfig[],
): TraceResult {
  const dir = direction.clone().normalize();

  // 与底板 y = 0 的交点
  let tFloor = Infinity;
  if (dir.y < -1e-9) {
    tFloor = -eye.y / dir.y;
  }
  const floorHit = Number.isFinite(tFloor) && tFloor >= 0
    ? eye.clone().addScaledVector(dir, tFloor)
    : null;

  const raw: Array<{ slab: SlabConfig; t0: number; t1: number }> = [];

  for (const slab of slabs) {
    if (!slab.enabled) continue;
    slab.anchor.updateMatrixWorld(true);
    _tmpInv.copy(slab.anchor.matrixWorld).invert();

    _tmpOrigin.copy(eye).applyMatrix4(_tmpInv);
    _tmpDir.copy(dir).transformDirection(_tmpInv);

    const hit = rayAABB(
      _tmpOrigin.x, _tmpOrigin.y, _tmpOrigin.z,
      _tmpDir.x, _tmpDir.y, _tmpDir.z,
      slab.width / 2, slab.thickness / 2, slab.depth / 2,
    );
    if (!hit) continue;

    // 裁到 [0, tFloor]：底板之后的部分看不到
    const t1 = Math.min(hit.t1, Number.isFinite(tFloor) ? tFloor : hit.t1);
    const t0 = Math.max(hit.t0, 0);
    if (t1 <= t0) continue;

    raw.push({ slab, t0, t1 });
  }

  // 沿光线排序（近 → 远）
  raw.sort((a, b) => a.t0 - b.t0);

  const segments: SlabSegment[] = [];
  const total = new THREE.Vector3(1, 1, 1);
  let tracedDistance = Number.isFinite(tFloor) ? tFloor : 0;

  for (const r of raw) {
    const enter = eye.clone().addScaledVector(dir, r.t0);
    const exit = eye.clone().addScaledVector(dir, r.t1);
    const length = r.t1 - r.t0;
    const eyeInside = r.t0 <= 1e-9;
    const tr = new THREE.Vector3(
      Math.exp(-r.slab.sigma.x * length),
      Math.exp(-r.slab.sigma.y * length),
      Math.exp(-r.slab.sigma.z * length),
    );
    total.multiply(tr);
    if (!Number.isFinite(tFloor)) tracedDistance = Math.max(tracedDistance, r.t1);

    segments.push({
      slabId: r.slab.id,
      slabName: r.slab.name,
      enter,
      exit,
      length,
      transmittance: tr,
      eyeInside,
    });
  }

  const base = floorHit ? checkerColor(floorHit) : new THREE.Vector3(0.08, 0.09, 0.11);
  const colorLinear = base.clone().multiply(total);
  const colorSRGB = new THREE.Vector3(
    linearToSRGB(colorLinear.x),
    linearToSRGB(colorLinear.y),
    linearToSRGB(colorLinear.z),
  );

  return {
    segments,
    totalTransmittance: total,
    floorHit,
    tracedDistance,
    missesAllSlabs: segments.length === 0,
    colorLinear,
    colorSRGB,
  };
}

/** 便捷封装：从相机过某世界点构造观察线并追踪 */
export function traceThroughPoint(
  camera: THREE.Camera,
  point: THREE.Vector3,
  slabs: SlabConfig[],
): TraceResult {
  const eye = new THREE.Vector3();
  camera.getWorldPosition(eye);
  const dir = point.clone().sub(eye).normalize();
  return traceRay(eye, dir, slabs);
}

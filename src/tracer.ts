import * as THREE from 'three';
import type { WaterField } from './water';

/** 空气 / 水 折射率 */
export const N_AIR = 1.0;
export const N_WATER = 1.333;

export interface TraceParams {
  time: number;
  /** 单位向量,指向下方(光的传播方向) */
  lightDir: THREE.Vector3;
  depth: number;
  width: number;   // 盘 x 向宽度
  height: number;  // 盘 z 向宽度
  raysPerSide: number;
}

export interface SampleRay {
  /** 入射点(水面处) */
  entry: THREE.Vector3;
  /** 光线终止点:底面落点,或出界时侧壁上的穿出点 */
  end: THREE.Vector3;
  /** 底面落点(出界时为 null) */
  bottomHit: THREE.Vector3 | null;
  outOfBounds: boolean;
}

export interface TraceOutput {
  /** res² 相对照度:全平水面 + 均匀入射时处处 = 1 */
  hist: Float32Array;
  /** 直方图分辨率(= 取样密度,保证全平时每格恰好 1 条光线) */
  res: number;
  maxE: number;
  meanE: number;
  outCount: number;
  totalRays: number;
  /** 固定位置的一组可查看样例光线 */
  sampleRays: SampleRay[];
  /** 用于画线的一个稀疏子集 */
  vizRays: { a: THREE.Vector3; b: THREE.Vector3; out: boolean }[];
}

/** Snell 折射(向量形式)。d、n 均为单位向量,n 指向入射侧。 */
export function refract(
  d: THREE.Vector3,
  n: THREE.Vector3,
  eta: number,
  out = new THREE.Vector3(),
): THREE.Vector3 | null {
  const cosI = -d.dot(n);
  const sin2T = eta * eta * (1 - cosI * cosI);
  if (sin2T > 1) return null; // 全反射(空气→水不会发生,防御性处理)
  const cosT = Math.sqrt(1 - sin2T);
  return out.copy(d).multiplyScalar(eta).addScaledVector(n, eta * cosI - cosT).normalize();
}

const ETA = N_AIR / N_WATER;

/** 追一条从 (x, z) 正上方沿 lightDir 入射的光线。 */
function traceOne(
  field: WaterField,
  t: number,
  x: number,
  z: number,
  dir: THREE.Vector3,
  depth: number,
  W: number,
  H: number,
): SampleRay {
  const y = field.height(x, z, t);
  const n = field.normal(x, z, t);
  const entry = new THREE.Vector3(x, y, z);
  const r = refract(dir, n, ETA);
  if (!r || r.y >= -1e-9) {
    // 折射后几乎水平:视为跑出盘外,画到远处侧壁
    const end = entry.clone().addScaledVector(r ?? dir, 2 * Math.max(W, H));
    return { entry, end, bottomHit: null, outOfBounds: true };
  }

  // 与平底 y = -depth 的交点
  const sPlane = (-depth - y) / r.y;
  // 与四面侧壁的交点参数(取最小正值)
  let sWall = Infinity;
  if (r.x > 1e-12) sWall = Math.min(sWall, (W / 2 - x) / r.x);
  else if (r.x < -1e-12) sWall = Math.min(sWall, (-W / 2 - x) / r.x);
  if (r.z > 1e-12) sWall = Math.min(sWall, (H / 2 - z) / r.z);
  else if (r.z < -1e-12) sWall = Math.min(sWall, (-H / 2 - z) / r.z);

  if (sWall < sPlane) {
    const end = entry.clone().addScaledVector(r, sWall);
    return { entry, end, bottomHit: null, outOfBounds: true };
  }
  const hit = entry.clone().addScaledVector(r, sPlane);
  return { entry, end: hit.clone(), bottomHit: hit, outOfBounds: false };
}

/** 样例光线的固定入射位置(盘内 8 个点) */
const SAMPLE_POS: [number, number][] = [
  [-0.70, -0.60], [-0.25, -0.55], [0.30, -0.65], [0.72, -0.50],
  [-0.62, 0.45], [-0.10, 0.60], [0.35, 0.50], [0.75, 0.62],
];

const MAX_VIZ_RAYS = 600;

export function traceCaustics(field: WaterField, p: TraceParams): TraceOutput {
  const { time, lightDir, depth, width: W, height: H, raysPerSide: N } = p;
  // 直方图分辨率跟随取样密度:全平水面上每条光线恰好落入一格,
  // 均匀照明严格对应 E = 1;加密取样只会让纹变细,不会让底板变亮。
  const histRes = N;
  const hist = new Float32Array(histRes * histRes);
  let outCount = 0;
  const vizRays: TraceOutput['vizRays'] = [];
  const stride = Math.max(1, Math.round(N / Math.sqrt(MAX_VIZ_RAYS)));

  for (let iy = 0; iy < N; iy++) {
    const z = -H / 2 + ((iy + 0.5) / N) * H;
    for (let ix = 0; ix < N; ix++) {
      const x = -W / 2 + ((ix + 0.5) / N) * W;
      const ray = traceOne(field, time, x, z, lightDir, depth, W, H);
      if (ray.outOfBounds) {
        outCount++;
      } else if (ray.bottomHit) {
        const cx = Math.floor(((ray.bottomHit.x + W / 2) / W) * histRes);
        const cz = Math.floor(((ray.bottomHit.z + H / 2) / H) * histRes);
        if (cx >= 0 && cx < histRes && cz >= 0 && cz < histRes) {
          hist[cz * histRes + cx]++;
        }
      }
      if (ix % stride === 0 && iy % stride === 0) {
        vizRays.push({ a: ray.entry, b: ray.end, out: ray.outOfBounds });
      }
    }
  }

  // 能量归一:全平水面 + 均匀照明时每格期望收到恰好 1 条光线,
  // 因此 E = count · res² / N² = count(res = N),均匀照明对应 E = 1。
  const norm = (histRes * histRes) / (N * N);
  let maxE = 0;
  let sum = 0;
  for (let i = 0; i < hist.length; i++) {
    const e = hist[i] * norm;
    hist[i] = e;
    if (e > maxE) maxE = e;
    sum += e;
  }

  const sampleRays = SAMPLE_POS.map(([x, z]) =>
    traceOne(field, time, x, z, lightDir, depth, W, H),
  );

  return {
    hist,
    res: histRes,
    maxE,
    meanE: sum / hist.length,
    outCount,
    totalRays: N * N,
    sampleRays,
    vizRays,
  };
}

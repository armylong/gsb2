// 三种表面的程序化纹理生成：反照率 / 切线空间法线 / 粗糙度遮罩。
// 全部为 CPU 确定性生成，没有任何外部图片；本文件只被懒加载的舞台模块引用。

import type { MaterialRenderParams } from '../../data/materials';
import { checkpoint } from '../../debug/registry';
import { mulberry32, normalMapFromHeight, ValueNoise2D, type SurfaceTextures } from './noise';

function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function createImage(size: number): { rgba: Uint8Array; height: Float32Array } {
  return { rgba: new Uint8Array(size * size * 4), height: new Float32Array(size * size) };
}

function setPixel(rgba: Uint8Array, size: number, x: number, y: number, r: number, g: number, b: number, a = 255): void {
  const i = (y * size + x) * 4;
  rgba[i] = r < 0 ? 0 : r > 255 ? 255 : r | 0;
  rgba[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g | 0;
  rgba[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b | 0;
  rgba[i + 3] = a;
}

/** 01 高光釉瓷：象牙白釉底 + 云雾 + 稀疏釉点，微观平整 */
function buildGlaze(size: number, seed: number): SurfaceTextures {
  const vn = new ValueNoise2D(seed);
  const rnd = mulberry32(seed ^ 0x9e37);
  const { rgba, height } = createImage(size);
  const base: [number, number, number] = [236, 230, 217];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cloud = vn.fbm(x * 0.022, y * 0.022, 4) - 0.5;
      const fine = vn.noise(x * 0.16, y * 0.16) - 0.5;
      const grain = hash2(x, y, seed) - 0.5;
      const v = cloud * 20 + fine * 5 + grain * 5;
      setPixel(rgba, size, x, y, base[0] + v, base[1] + v * 0.96, base[2] + v * 0.85);
      height[y * size + x] = 0.5 + cloud * 0.16 + fine * 0.05 + grain * 0.03;

      const speck = hash2(x, y, seed + 17);
      if (speck > 0.999) {
        // 少量釉下杂点：与底色混合而非硬覆盖，避免看起来像砂眼
        const i = (y * size + x) * 4;
        const blend = 0.4 + rnd() * 0.25;
        const sr = 150 + rnd() * 16;
        const sg = 138 + rnd() * 14;
        const sb = 116 + rnd() * 12;
        rgba[i] = rgba[i] * (1 - blend) + sr * blend;
        rgba[i + 1] = rgba[i + 1] * (1 - blend) + sg * blend;
        rgba[i + 2] = rgba[i + 2] * (1 - blend) + sb * blend;
      }
    }
  }
  const normal = normalMapFromHeight(height, size, 1.6);
  const rough = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const m = 0.5 + (vn.fbm(x * 0.03 + 40, y * 0.03 + 9, 3) - 0.5) * 0.5;
      const v = Math.round(Math.max(0, Math.min(1, m)) * 255);
      const i = (y * size + x) * 4;
      rough[i] = rough[i + 1] = rough[i + 2] = v;
      rough[i + 3] = 255;
    }
  }
  return { albedo: { width: size, height: size, rgba }, normal, roughness: { width: size, height: size, rgba: rough } };
}

/** 02 拉丝金属：沿 x 的同向槽纹，行级随机 + 高频横向微槽 */
function buildBrush(size: number, seed: number): SurfaceTextures {
  const vn = new ValueNoise2D(seed + 5);
  const rnd = mulberry32(seed ^ 0x51a7);
  const { rgba, height } = createImage(size);
  const base: [number, number, number] = [197, 203, 213];

  // 每行一条平滑随机的拉丝亮度/高度
  const rowStreak = new Float32Array(size);
  let s = 0;
  for (let y = 0; y < size; y++) {
    s = s * 0.82 + (rnd() * 2 - 1) * 0.4;
    rowStreak[y] = Math.max(-1, Math.min(1, s * 0.55));
  }
  // 少量更亮/更暗的长划痕行
  const scratchRows = new Map<number, number>();
  for (let i = 0; i < 130; i++) {
    scratchRows.set(Math.floor(rnd() * size), (rnd() > 0.5 ? 1 : -1) * (0.5 + rnd() * 0.5));
  }

  const rough = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const streak = rowStreak[y];
    const scratch = scratchRows.get(y) ?? 0;
    for (let x = 0; x < size; x++) {
      const micro = vn.noise(x * 0.06, y * 0.9) - 0.5; // 沿 y 快速变化、沿 x 缓慢 → 横向槽
      const grain = hash2(x, y, seed + 3) - 0.5;
      const along = vn.noise(x * 0.015, y * 0.015) - 0.5;
      const shade = streak * 10 + micro * 7 + grain * 5 + scratch * 9 + along * 5;
      setPixel(rgba, size, x, y, base[0] + shade, base[1] + shade, base[2] + shade * 1.04);
      height[y * size + x] = 0.5 + streak * 0.14 + micro * 0.08 + grain * 0.02 + scratch * 0.02;

      const m = Math.max(0, Math.min(1, 0.5 + streak * 0.42 + micro * 0.28 + grain * 0.18));
      const v = Math.round(m * 255);
      const i = (y * size + x) * 4;
      rough[i] = rough[i + 1] = rough[i + 2] = v;
      rough[i + 3] = 255;
    }
  }
  const normal = normalMapFromHeight(height, size, 1.2);
  return { albedo: { width: size, height: size, rgba }, normal, roughness: { width: size, height: size, rgba: rough } };
}

/** 03 磨砂微水泥：水泥云斑 + 粗细骨料颗粒（同时写入反照率与高度） */
function buildMatte(size: number, seed: number): SurfaceTextures {
  const vn = new ValueNoise2D(seed + 11);
  const rnd = mulberry32(seed ^ 0x77c1);
  const { rgba, height } = createImage(size);
  const base: [number, number, number] = [168, 162, 149];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cloud = vn.fbm(x * 0.012, y * 0.012, 5) - 0.5;
      const fine = vn.fbm(x * 0.09, y * 0.09, 3) - 0.5;
      const grain = hash2(x, y, seed + 9) - 0.5;
      const v = cloud * 26 + fine * 9 + grain * 12;
      setPixel(rgba, size, x, y, base[0] + v, base[1] + v * 0.97, base[2] + v * 0.9);
      height[y * size + x] = 0.5 + cloud * 0.3 + fine * 0.12 + grain * 0.06;
    }
  }

  // 骨料颗粒：深色/浅色小圆粒，带高斯凸起（对比克制，远看是水泥而非波点）
  const speckCount = Math.floor(size * 2.6);
  for (let k = 0; k < speckCount; k++) {
    const cx = rnd() * size;
    const cy = rnd() * size;
    const r = 0.7 + rnd() * 2.8;
    const dark = rnd() > 0.42;
    const shade = dark ? 96 + rnd() * 26 : 200 + rnd() * 24;
    const cr = shade * (dark ? 0.98 : 1);
    const cg = shade * (dark ? 0.94 : 0.98);
    const cb = shade * (dark ? 0.84 : 0.92);
    const amp = 0.04 + rnd() * 0.12;
    const x0 = Math.max(0, Math.floor(cx - r - 1));
    const x1 = Math.min(size - 1, Math.ceil(cx + r + 1));
    const y0 = Math.max(0, Math.floor(cy - r - 1));
    const y1 = Math.min(size - 1, Math.ceil(cy + r + 1));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - cx, y - cy);
        if (d > r + 0.6) continue;
        const falloff = Math.max(0, 1 - d / (r + 0.6));
        const i = (y * size + x) * 4;
        const blend = 0.18 + falloff * 0.34;
        rgba[i] = rgba[i] * (1 - blend) + cr * blend;
        rgba[i + 1] = rgba[i + 1] * (1 - blend) + cg * blend;
        rgba[i + 2] = rgba[i + 2] * (1 - blend) + cb * blend;
        height[y * size + x] += amp * falloff * falloff;
      }
    }
  }

  const normal = normalMapFromHeight(height, size, 2.0);
  const rough = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const m = 0.78 + (vn.fbm(x * 0.02 + 7, y * 0.02 + 3, 3) - 0.5) * 0.4;
      const v = Math.round(Math.max(0, Math.min(1, m)) * 255);
      const i = (y * size + x) * 4;
      rough[i] = rough[i + 1] = rough[i + 2] = v;
      rough[i + 3] = 255;
    }
  }
  return { albedo: { width: size, height: size, rgba }, normal, roughness: { width: size, height: size, rgba: rough } };
}

export async function buildSurfaceTextures(
  params: MaterialRenderParams,
  signal: AbortSignal,
): Promise<SurfaceTextures> {
  // 先让出一帧，确保 loading 文案已经绘制；慢初始化钩子也在这里生效
  await checkpoint(signal);
  let textures: SurfaceTextures;
  switch (params.mode) {
    case 'glaze':
      textures = buildGlaze(params.textureSize, params.seed);
      break;
    case 'brush':
      textures = buildBrush(params.textureSize, params.seed);
      break;
    case 'matte':
      textures = buildMatte(params.textureSize, params.seed);
      break;
  }
  // 纹理生成是主线程重活；完成后再检查一次中止信号
  await checkpoint(signal);
  return textures;
}

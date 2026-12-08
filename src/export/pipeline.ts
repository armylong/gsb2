// 导出管线共享算法：主线程旧版与 Worker 新版使用完全相同的像素核，
// 因此同一选区/尺寸/设置下两版结果内容一致（仅编码线程与调用方式不同）。
import { IMAGE_SEED } from '../config';
import type { CropRect } from '../types';

export const ENHANCE_SEED = IMAGE_SEED;

/** 整数坐标哈希 → [0,1)，确定性颗粒/纹理用。 */
export function hash2i(x: number, y: number, salt = 0): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(ENHANCE_SEED + salt, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function yieldToLoop(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler?.yield) return scheduler.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 把选区绘制到目标尺寸画布（高质量缩放）。 */
export function drawCropToCanvas(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  source: CanvasImageSource,
  crop: CropRect,
  width: number,
  height: number,
): void {
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, crop.x, crop.y, crop.w, crop.h, 0, 0, width, height);
}

/**
 * 单个像素带的“印痕强化”：3×3 非锐化 + 对比度曲线 + 确定性颗粒。
 * 从 src（getImageData 的原始拷贝）读数，写入 dst（ImageData.data），避免就地覆盖邻域。
 * 这是导出时真正的 CPU 负载：高清版 4960×7016 ≈ 3480 万像素 × 27 次邻域读取。
 */
export function processBand(
  src: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  width: number,
  y0: number,
  y1: number,
): void {
  const height = dst.length / 4 / width;
  for (let y = y0; y < y1; y++) {
    const yUp = y > 0 ? y - 1 : 0;
    const yDn = y < height - 1 ? y + 1 : height - 1;
    const row = y * width * 4;
    const rowUp = yUp * width * 4;
    const rowDn = yDn * width * 4;
    for (let x = 0; x < width; x++) {
      const xL = x > 0 ? x - 1 : 0;
      const xR = x < width - 1 ? x + 1 : width - 1;
      const i = row + x * 4;
      for (let c = 0; c < 3; c++) {
        const center = src[i + c];
        const blur =
          (src[rowUp + xL * 4 + c] +
            src[rowUp + x * 4 + c] +
            src[rowUp + xR * 4 + c] +
            src[row + xL * 4 + c] +
            center +
            src[row + xR * 4 + c] +
            src[rowDn + xL * 4 + c] +
            src[rowDn + x * 4 + c] +
            src[rowDn + xR * 4 + c]) /
          9;
        // 非锐化掩膜 + 对比度 + 颗粒
        let v = center + 0.55 * (center - blur);
        v = (v - 128) * 1.12 + 128;
        const grain = (hash2i(x, y, c * 17 + 5) - 0.5) * 9;
        v += grain;
        dst[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
      dst[i + 3] = 255;
    }
  }
}

export interface EnhanceOptions {
  /** 每个分带的行数；Infinity 表示一次性同步跑完（旧版行为，会产生长任务）。 */
  bandRows: number;
  onProgress?: (progress: number, phase: string) => void;
  isCanceled?: () => boolean;
}

/**
 * 在画布上执行强化：getImageData → 分带处理（可让出事件循环/响应取消/上报进度）→ putImageData。
 * 进度区间约定 0.15 → 0.80。
 */
export async function enhanceCanvas(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
  options: EnhanceOptions,
): Promise<void> {
  const imageData = ctx.getImageData(0, 0, width, height);
  const src = new Uint8ClampedArray(imageData.data);
  const dst = imageData.data;
  const totalRows = height;
  const bandRows = Number.isFinite(options.bandRows) ? options.bandRows : totalRows;

  for (let y0 = 0; y0 < totalRows; y0 += bandRows) {
    const y1 = Math.min(totalRows, y0 + bandRows);
    processBand(src, dst, width, y0, y1);
    const ratio = y1 / totalRows;
    options.onProgress?.(0.15 + ratio * 0.65, `印痕强化 ${Math.round(ratio * 100)}%`);
    if (options.isCanceled?.()) {
      const err = new Error('export canceled') as Error & { name: string };
      err.name = 'ExportCanceled';
      throw err;
    }
    if (bandRows < totalRows) {
      // 每个分带后让出一次事件循环：Worker 中可处理消息/取消，主线程中可绘制进度。
      await yieldToLoop();
    }
  }
  ctx.putImageData(imageData, 0, 0);
}

export async function sha256Hex(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** 同步 dataURL → Blob（旧版主线程编码路径使用）。 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',');
  const head = dataUrl.slice(0, comma);
  const base64 = dataUrl.slice(comma + 1);
  const mimeMatch = /data:([^;]+)/.exec(head);
  const mime = mimeMatch?.[1] ?? 'image/png';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

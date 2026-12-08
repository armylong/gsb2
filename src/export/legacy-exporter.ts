// 旧版（v1 对照）：全部导出工作在主线程同步完成。
// 像素强化是一个完整的同步长任务（高清图约数秒），随后 toDataURL 同步编码又是一个长任务——
// 这正是“导出大图时别的按钮刹那间点不动”的复现。仅在阶段之间让出一帧以绘制进度，
// 并在检查点响应取消标志（同步长任务期间排队的点击要等长任务结束后才会处理）。
import type { ExportParams } from '../types';
import type { ExportRunner, ProgressHandler, RunOutcome } from './runner';
import { ExportCanceledError } from './job-token';
import {
  dataUrlToBlob,
  drawCropToCanvas,
  nextAnimationFrame,
  processBand,
  sha256Hex,
} from './pipeline';

export function startLegacyExport(
  params: ExportParams,
  source: HTMLImageElement,
  onProgress: ProgressHandler,
): ExportRunner {
  const cancelState = { cancelled: false };

  const promise = (async (): Promise<RunOutcome> => {
    const startedAt = performance.now();
    onProgress(0.03, '准备画布（主线程）');
    // 先让出一帧，让“运行中”状态与进度条有机会绘制。
    await nextAnimationFrame();
    if (cancelState.cancelled) throw new ExportCanceledError();

    const canvas = document.createElement('canvas');
    canvas.width = params.width;
    canvas.height = params.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D 上下文不可用');

    onProgress(0.08, '按选区裁切并缩放');
    drawCropToCanvas(ctx, source, params.crop, params.width, params.height);

    onProgress(0.18, '印痕强化（同步像素处理，将阻塞主线程）');
    await nextAnimationFrame();
    if (cancelState.cancelled) throw new ExportCanceledError();

    // 关键对照点：一次性跑完所有行，不做分带让出 → 产生长任务。
    const imageData = ctx.getImageData(0, 0, params.width, params.height);
    const src = new Uint8ClampedArray(imageData.data);
    processBand(src, imageData.data, params.width, 0, params.height);
    ctx.putImageData(imageData, 0, 0);
    onProgress(0.82, '同步编码（toDataURL）');

    // 再让一帧：长任务结束后，排队的点击（取消/重导）此时才有机会被处理。
    await nextAnimationFrame();
    if (cancelState.cancelled) throw new ExportCanceledError();

    // 同步编码：第二个主线程长任务。
    const dataUrl = canvas.toDataURL(params.format, params.quality);
    const blob = dataUrlToBlob(dataUrl);
    const sha256 = await sha256Hex(blob);
    return { blob, sha256, elapsedMs: performance.now() - startedAt };
  })();

  return {
    promise,
    cancel() {
      // 无法中断正在执行的同步长任务；只置标志，在下一个检查点退出。
      cancelState.cancelled = true;
    },
  };
}

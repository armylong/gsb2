// 新版（v2）：动态创建导出 Worker（Vite 会把它打成独立 chunk，开始导出时才请求）。
// 大图由 Worker 自行 fetch/解码；主线程不持有 35MP 位图的像素处理负担。
// 取消 = terminate worker，立即释放线程；晚到消息因 settled 标志被忽略。
import type { ExportParams } from '../types';
import type { ExportRunner, ProgressHandler, RunOutcome } from './runner';
import type { WorkerResponse } from './protocol';
import { ExportCanceledError } from './job-token';

export function startWorkerExport(
  params: ExportParams,
  source: HTMLImageElement,
  onProgress: ProgressHandler,
): ExportRunner {
  let worker: Worker | null = null;
  let cancelled = false;
  let settled = false;
  let rejectOuter: (error: unknown) => void = () => {};

  const promise = new Promise<RunOutcome>((resolve, reject) => {
    rejectOuter = reject;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      try {
        worker?.terminate();
      } catch {
        /* ignore */
      }
      fn();
    };

    try {
      // 立即创建 Worker：worker chunk 在点击开始时即被请求（懒加载边界清晰）。
      worker = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' });

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        if (msg.type === 'progress') {
          onProgress(msg.progress, msg.phase);
        } else if (msg.type === 'done') {
          finish(() => resolve({ blob: msg.blob, sha256: msg.sha256, elapsedMs: msg.elapsedMs }));
        } else if (msg.type === 'error') {
          finish(() => reject(new Error(msg.message)));
        }
      };
      worker.onerror = (event) => {
        finish(() => reject(new Error(event.message || '导出 Worker 发生错误')));
      };

      // source.src 是预览图的绝对 URL（与首屏 /test-rubbing.png 同一张图）。
      worker.postMessage({ type: 'run', params, imageUrl: source.src });
      if (cancelled) throw new ExportCanceledError();
    } catch (error) {
      finish(() => reject(error instanceof ExportCanceledError ? error : error));
    }
  });

  return {
    promise,
    cancel() {
      cancelled = true;
      if (!settled) {
        try {
          worker?.terminate();
        } catch {
          /* ignore */
        }
        settled = true;
        rejectOuter(new ExportCanceledError());
      }
    },
  };
}

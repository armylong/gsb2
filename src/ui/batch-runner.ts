import type { ReviewStore } from '../core/store';
import type { BatchItem } from '../core/engine';

// worker 走动态 import：冷开做单条复核时不会下载整批判定资源。
export interface BatchHandle {
  promise: Promise<{ applied: number; skipped: number }>;
  cancel: () => void;
}

export function runBatch(
  store: ReviewStore,
  toleranceId: string,
  opts: { artificialDelayMs?: number; onProgress?: (p: number) => void } = {}
): BatchHandle {
  const run = store.startBatchRun(toleranceId);
  let cancelled = false;

  const promise = (async () => {
    // 延迟创建 worker：只有真正发起整批判定才下载这段脚本。
    // 全仓库仅此一处动态引用 worker，保证它是独立懒加载 chunk、不会混进冷开包。
    const { default: WorkerCtor } = await import('../core/judge.worker.ts?worker');
    const worker = new WorkerCtor();
    const readings: Array<[string, number | null]> = store.states.map((s) => [
      s.pointId,
      s.readingUm
    ]);

    return new Promise<{ applied: number; skipped: number }>((resolve, reject) => {
      const timer = opts.artificialDelayMs
        ? window.setTimeout(() => {
            if (cancelled) return;
            worker.postMessage({
              type: 'batch',
              runId: run.runId,
              defs: store.job.points,
              tolerance: store.getTolerance(toleranceId)!,
              readings
            });
          }, opts.artificialDelayMs)
        : 0;
      if (!opts.artificialDelayMs) {
        worker.postMessage({
          type: 'batch',
          runId: run.runId,
          defs: store.job.points,
          tolerance: store.getTolerance(toleranceId)!,
          readings
        });
      }

      let totals = { applied: 0, skipped: 0 };
      worker.onmessage = (ev: MessageEvent) => {
        if (cancelled) return;
        const msg = ev.data as
          | { type: 'progress'; runId: string; progress: number }
          | { type: 'done'; runId: string; items: BatchItem[] };
        if (msg.runId !== run.runId) return;
        if (msg.type === 'progress') {
          store.applyBatchResults(run.runId, [], msg.progress);
          opts.onProgress?.(msg.progress);
        } else {
          totals = store.applyBatchResults(run.runId, msg.items);
          store.finishBatchRun(run.runId);
          worker.terminate();
          window.clearTimeout(timer);
          resolve(totals);
        }
      };
      worker.onerror = (err) => {
        worker.terminate();
        window.clearTimeout(timer);
        store.finishBatchRun(run.runId);
        reject(err);
      };
    });
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
    }
  };
}

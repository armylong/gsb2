/// <reference lib="webworker" />
import { judgeBatch } from './engine';
import type { PointDef, ToleranceSet } from './types';

// 整批判定 worker：50,000 条计算移出主线程，判定期间键盘切格与中文输入不被阻塞。
interface BatchRequest {
  type: 'batch';
  runId: string;
  defs: PointDef[];
  tolerance: ToleranceSet;
  readings: Array<[string, number | null]>;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<BatchRequest>) => {
  const req = ev.data;
  if (req.type !== 'batch') return;
  const readings = new Map(req.readings);
  const results = judgeBatch(req.defs, readings, req.tolerance, (done, total) => {
    ctx.postMessage({ type: 'progress', runId: req.runId, progress: done / total });
  });
  ctx.postMessage({
    type: 'done',
    runId: req.runId,
    items: Array.from(results.values())
  });
};

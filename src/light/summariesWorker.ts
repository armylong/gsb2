import type { BatchCode } from '../core/catalog';
import { buildBatch } from '../core/batches';
import type { BatchSummary } from '../core/batches';

/** Worker payload: batch summaries only (never the readings arrays). */
interface SummaryRequest {
  readonly type: 'summaries';
  readonly codes: readonly BatchCode[];
}

type Request = SummaryRequest;

self.onmessage = (event: MessageEvent<Request>) => {
  const msg = event.data;
  if (msg.type !== 'summaries') return;
  const summaries: Partial<Record<BatchCode, BatchSummary>> = {};
  for (const code of msg.codes) {
    // The generator runs off the main thread, so the home page paints names first.
    const data = buildBatch(code);
    summaries[code] = data.summary;
  }
  (self as unknown as Worker).postMessage({ type: 'summaries', summaries });
};

export {};

/** 高精度表图片加载器：
 *  - 只在表页成为当前页时由 PaneView 调用（正文/清单阶段不触碰图片 URL）；
 *  - 每次调用携带独立 AbortSignal，切页/关窗立即中止底层 fetch 与重试定时器；
 *  - 临时失败（网络中断、429、5xx）按指数退避自动重试，永久 4xx 不重试；
 *  - 成功的 Blob 进全局缓存，同一会话内重开档案/回到表页不再产生网络请求。 */

import { TABLE_MAX_ATTEMPTS } from '../config';
import type { TablePhase } from '../types';
import { activity } from './activity';

export interface CachedTable {
  blobUrl: string;
  bytes: number;
}

/** 会话级 Blob 缓存：仅缓存成功结果；固定夹具总量很小（8 张图），不做淘汰。 */
const blobCache = new Map<string, CachedTable>();

export function getCachedTable(url: string): CachedTable | undefined {
  return blobCache.get(url);
}

export class TableAbortedError extends Error {
  constructor() {
    super('table load aborted');
    this.name = 'TableAbortedError';
  }
}

export class TableLoadError extends Error {
  readonly retriable: boolean;
  constructor(message: string, retriable: boolean) {
    super(message);
    this.name = 'TableLoadError';
    this.retriable = retriable;
  }
}

export interface LoadTableOptions {
  signal: AbortSignal;
  archiveId: string;
  tableId: string;
  onPhase?: (phase: TablePhase) => void;
}

function isAbortLike(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err instanceof TableAbortedError) return true;
  return err instanceof Error && err.name === 'AbortError';
}

function describeNetworkError(err: unknown): string {
  if (err instanceof Error) {
    if (err.message === 'Failed to fetch') return '网络连接中断（下载被临时中断）';
    return err.message;
  }
  return '网络临时故障';
}

function backoffDelayMs(attempt: number): number {
  // attempt 从 1 开始（第 1 次重试前）：300ms, 600ms, 1200ms，加少量抖动
  const base = 300 * 2 ** Math.max(0, attempt - 1);
  const jitter = Math.floor(Math.random() * 120);
  return Math.min(base + jitter, 2000);
}

/** 可被 abort 打断的延时；abort 时 reject TableAbortedError 并清理定时器。 */
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new TableAbortedError());
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new TableAbortedError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function loadTableImage(
  url: string,
  options: LoadTableOptions,
): Promise<CachedTable> {
  const { signal, archiveId, tableId, onPhase } = options;

  const cached = blobCache.get(url);
  if (cached) {
    onPhase?.({ phase: 'ready', bytes: cached.bytes });
    return cached;
  }

  const ledgerEntry = activity.begin(url, { archiveId, tableId });
  let attempt = 0;
  let lastReason = '网络临时故障';

  while (attempt < TABLE_MAX_ATTEMPTS) {
    if (signal.aborted) {
      activity.finish(ledgerEntry.id, { outcome: 'aborted', reason: 'aborted before start' });
      throw new TableAbortedError();
    }

    attempt += 1;
    activity.recordAttempt(ledgerEntry.id, attempt);
    onPhase?.({ phase: 'loading', attempt, loaded: 0, total: 0 });

    // 每次尝试用独立控制器，外部 signal 中止时联动中止本次 fetch（含流式读取）。
    const attemptController = new AbortController();
    const linkAbort = () => attemptController.abort();
    signal.addEventListener('abort', linkAbort, { once: true });

    try {
      const response = await fetch(url, {
        signal: attemptController.signal,
        cache: 'default',
        headers: { Accept: 'image/png,image/*;q=0.8,*/*;q=0.5' },
      });

      if (!response.ok) {
        const retriable = response.status === 429 || response.status === 503 || response.status >= 500;
        lastReason =
          response.status === 429
            ? '网站提示访问过于频繁（HTTP 429）'
            : `服务器临时出错（HTTP ${response.status}）`;
        if (retriable && attempt < TABLE_MAX_ATTEMPTS) {
          const delayMs = backoffDelayMs(attempt);
          onPhase?.({ phase: 'retrying', attempt: attempt + 1, delayMs, reason: lastReason });
          activity.addPendingRetry(1);
          try {
            await abortableDelay(delayMs, signal);
          } finally {
            activity.addPendingRetry(-1);
          }
          continue;
        }
        throw new TableLoadError(lastReason, retriable);
      }

      const total = Number(response.headers.get('content-length') ?? 0) || 0;
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let loaded = 0;
      let lastProgressEmit = 0;

      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            loaded += value.byteLength;
            const now = performance.now();
            if (now - lastProgressEmit > 90) {
              lastProgressEmit = now;
              onPhase?.({ phase: 'loading', attempt, loaded, total });
            }
          }
        }
      }

      const contentType = response.headers.get('content-type') ?? 'image/png';
      const blob = new Blob(chunks as BlobPart[], { type: contentType });
      const blobUrl = URL.createObjectURL(blob);
      const result: CachedTable = { blobUrl, bytes: blob.size };
      blobCache.set(url, result);

      activity.finish(ledgerEntry.id, {
        outcome: 'ok',
        bytes: blob.size,
        reason: attempt > 1 ? `succeeded after ${attempt} attempts` : undefined,
      });
      onPhase?.({ phase: 'ready', bytes: blob.size });
      return result;
    } catch (err) {
      if (signal.aborted || isAbortLike(err)) {
        activity.finish(ledgerEntry.id, { outcome: 'aborted', reason: 'cancelled by reader' });
        throw new TableAbortedError();
      }

      lastReason = describeNetworkError(err);
      const canRetry = attempt < TABLE_MAX_ATTEMPTS;
      if (canRetry) {
        const delayMs = backoffDelayMs(attempt);
        onPhase?.({ phase: 'retrying', attempt: attempt + 1, delayMs, reason: lastReason });
        activity.addPendingRetry(1);
        try {
          await abortableDelay(delayMs, signal);
        } finally {
          activity.addPendingRetry(-1);
        }
        continue;
      }

      activity.finish(ledgerEntry.id, { outcome: 'error', reason: lastReason });
      onPhase?.({ phase: 'error', message: lastReason });
      throw new TableLoadError(lastReason, false);
    } finally {
      signal.removeEventListener('abort', linkAbort);
    }
  }

  activity.finish(ledgerEntry.id, { outcome: 'error', reason: lastReason });
  onPhase?.({ phase: 'error', message: lastReason });
  throw new TableLoadError(lastReason, false);
}

/** 全局下载活动台账：记录每张高精度表的尝试、结果与时间戳，
 *  供顶栏活动指示器和真实浏览器基准/验证脚本核对“关闭后是否还有后台活动”。 */

export type AttemptOutcome = 'loading' | 'ok' | 'error' | 'aborted';

export interface LedgerEntry {
  id: number;
  url: string;
  archiveId: string;
  tableId: string;
  startedAt: number;
  endedAt?: number;
  attempts: number;
  retries: number;
  outcome: AttemptOutcome;
  bytes?: number;
  reason?: string;
}

export interface ActivitySnapshot {
  activeLoads: number;
  pendingRetries: number;
  entries: LedgerEntry[];
}

type Listener = () => void;

class ActivityLedger {
  private entries: LedgerEntry[] = [];
  private activeIds = new Set<number>();
  private pendingRetryCount = 0;
  private nextId = 1;
  private listeners = new Set<Listener>();

  begin(url: string, meta: { archiveId: string; tableId: string }): LedgerEntry {
    const entry: LedgerEntry = {
      id: this.nextId++,
      url,
      archiveId: meta.archiveId,
      tableId: meta.tableId,
      startedAt: performance.now(),
      attempts: 0,
      retries: 0,
      outcome: 'loading',
    };
    this.entries.push(entry);
    if (this.entries.length > 200) this.entries.shift();
    this.activeIds.add(entry.id);
    this.emit();
    return entry;
  }

  recordAttempt(id: number, attempt: number): void {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return;
    entry.attempts = attempt;
    if (attempt > 1) entry.retries = attempt - 1;
    this.emit();
  }

  addPendingRetry(delta: number): void {
    this.pendingRetryCount = Math.max(0, this.pendingRetryCount + delta);
    this.emit();
  }

  finish(
    id: number,
    patch: { outcome: AttemptOutcome; bytes?: number; reason?: string },
  ): void {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return;
    entry.outcome = patch.outcome;
    entry.endedAt = performance.now();
    if (patch.bytes !== undefined) entry.bytes = patch.bytes;
    if (patch.reason !== undefined) entry.reason = patch.reason;
    this.activeIds.delete(id);
    this.emit();
  }

  snapshot(): ActivitySnapshot {
    return {
      activeLoads: this.activeIds.size,
      pendingRetries: this.pendingRetryCount,
      entries: this.entries.map((e) => ({ ...e })),
    };
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

export const activity = new ActivityLedger();

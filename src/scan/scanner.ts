import { makeReceipt, type Receipt } from './receipt';

/** 录入 → 回执实际绘制到屏幕的耗时样本（双 rAF 口径），滚动保留最近 1000 条。 */
export class LatencyTracker {
  private samples: number[] = [];
  private readonly cap = 1000;

  record(ms: number): void {
    if (this.samples.length >= this.cap) this.samples.shift();
    this.samples.push(ms);
  }

  get count(): number {
    return this.samples.length;
  }

  percentile(p: number): number | null {
    if (this.samples.length === 0) return null;
    const sorted = [...this.samples].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[idx];
  }

  max(): number | null {
    return this.samples.length ? Math.max(...this.samples) : null;
  }

  reset(): void {
    this.samples = [];
  }
}

/** 一个班次一条扫码会话；回执永远挂在产生它的班次下，不会串班。 */
export class ScanSession {
  readonly shiftId: string;
  readonly startedAt = Date.now();
  readonly tracker = new LatencyTracker();
  private seq = 0;
  private receipts: Receipt[] = [];
  private readonly maxKeep = 500;
  acceptedCount = 0;
  rejectedCount = 0;
  last: Receipt | null = null;

  constructor(shiftId: string) {
    this.shiftId = shiftId;
  }

  submit(raw: string): Receipt {
    const receipt = makeReceipt(raw, this.shiftId, ++this.seq);
    if (receipt.accepted) this.acceptedCount++;
    else this.rejectedCount++;
    this.last = receipt;
    if (this.receipts.length >= this.maxKeep) this.receipts.shift();
    this.receipts.push(receipt);
    return receipt;
  }

  list(): readonly Receipt[] {
    return this.receipts;
  }
}

/** 班次注册表：切换班次只换当前会话，历史班次的回执仍保留可查。 */
export class ScanRegistry {
  private sessions = new Map<string, ScanSession>();
  active: ScanSession;

  constructor(initialShift: string) {
    this.active = new ScanSession(initialShift);
    this.sessions.set(initialShift, this.active);
  }

  switchShift(shiftId: string): ScanSession {
    let s = this.sessions.get(shiftId);
    if (!s) {
      s = new ScanSession(shiftId);
      this.sessions.set(shiftId, s);
    }
    this.active = s;
    return s;
  }

  shiftIds(): string[] {
    return [...this.sessions.keys()];
  }
}

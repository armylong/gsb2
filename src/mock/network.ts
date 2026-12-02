import type { BatchId } from '../data';
import type { CardCatalog, Quality } from '../types';
import { MockAbortError, generateImage } from './imageGenerator';

interface NetworkOptions {
  scenarioId: string;
  batchId: BatchId;
  catalog: Record<string, CardCatalog>;
}

interface FetchResult {
  dataUrl: string;
  width: number;
  height: number;
  delayMs: number;
  resourceName: string;
}

/** 固定种子伪随机：同一剧本每次运行顺序一致 */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function stableHash(input: string): number {
  let h = 7;
  for (let i = 0; i < input.length; i++) {
    h = Math.imul(h ^ input.charCodeAt(i), 2654435761);
  }
  return h >>> 0;
}

/**
 * 模拟图片网络：
 * - 两套可复现延迟剧本（固定 / 抖动乱序）
 * - 改名条目：旧资源名 404，新资源名 200
 * - fail-recover 条目：前两次 500，之后恢复
 * - very-slow 条目：低清 ~6s、高清 ~12s，模拟回得非常慢
 * - 支持 AbortSignal 取消，取消抛出 AbortError
 */
export class MockNetwork {
  private scenarioId: string;
  private batchId: BatchId;
  private catalog: Record<string, CardCatalog>;
  private failureCounts = new Map<string, number>();
  private active = new Map<number, { timer: ReturnType<typeof setTimeout>; signal: AbortSignal; onAbort: () => void }>();
  private nextRequestSeq = 1;
  private now: () => number;

  constructor(opts: NetworkOptions, now: () => number = () => performance.now()) {
    this.scenarioId = opts.scenarioId;
    this.batchId = opts.batchId;
    this.catalog = opts.catalog;
    this.now = now;
  }

  getScenario(): string {
    return this.scenarioId;
  }

  setScenario(scenarioId: string): void {
    this.scenarioId = scenarioId;
  }

  /** 换批次：目录更换，失败计数归零（新批次是一套全新的资源） */
  setBatch(batchId: BatchId, catalog: Record<string, CardCatalog>): void {
    this.batchId = batchId;
    this.catalog = catalog;
    this.failureCounts.clear();
  }

  /** 对照重跑：把当前批次目录恢复到初始状态（改名条目重新指向旧名） */
  resetCatalog(catalog: Record<string, CardCatalog>): void {
    this.catalog = catalog;
    this.failureCounts.clear();
  }

  /** 对照模式：失败计数归零，重新跑一遍的节奏与首次一致 */
  resetFailureState(): void {
    this.failureCounts.clear();
  }

  /** 查询资源名在服务端是否存在（改名条目的旧名返回 false） */
  resourceExists(cardId: string, quality: Quality, resourceName: string): boolean {
    const entry = this.catalog[cardId];
    if (!entry) return false;
    return entry.availableNames[quality] === resourceName;
  }

  /** 客户端清单当前引用的资源名（改名条目刷新目录前仍是旧名） */
  resourceNameFor(cardId: string, quality: Quality): string | null {
    return this.catalog[cardId]?.resourceNames[quality] ?? null;
  }

  /**
   * 刷新资源目录：把改名条目的清单引用切到服务端真实存在的新名。
   * 返回发生变更的卡片编号（编号不变，只换资源名）。
   */
  refreshManifest(): string[] {
    const changed: string[] = [];
    for (const [cardId, entry] of Object.entries(this.catalog)) {
      const qualities: Quality[] = ['low', 'high'];
      let touched = false;
      for (const q of qualities) {
        if (entry.resourceNames[q] !== entry.availableNames[q]) {
          entry.resourceNames[q] = entry.availableNames[q];
          touched = true;
        }
      }
      if (touched) changed.push(cardId);
    }
    return changed;
  }

  /** 当前批次是否还有未刷新的改名条目 */
  hasPendingRenames(): boolean {
    return Object.values(this.catalog).some(
      (e) => e.resourceNames.low !== e.availableNames.low || e.resourceNames.high !== e.availableNames.high,
    );
  }

  currentBatchId(): BatchId {
    return this.batchId;
  }

  private failKey(cardId: string, quality: Quality): string {
    return `${this.batchId}:${cardId}:${quality}`;
  }

  /** 计算本次请求耗时（毫秒），同一剧本下完全可复现 */
  delayFor(cardId: string, quality: Quality): number {
    const entry = this.catalog[cardId];
    if (entry?.verySlow) {
      return quality === 'low' ? 6000 : 12000;
    }
    const seed = stableHash(`${this.scenarioId}:${cardId}:${quality}`);
    if (this.scenarioId === 'jitter') {
      const rnd = seededRandom(seed);
      // 180ms ~ 2600ms 之间乱序
      return Math.round(180 + rnd() * 2420);
    }
    // 固定剧本：按编号哈希得到稳定的阶梯延迟
    return 300 + (seed % 9) * 220 + (quality === 'high' ? 250 : 0);
  }

  fetchImage(
    cardId: string,
    quality: Quality,
    resourceName: string,
    signal: AbortSignal,
  ): Promise<FetchResult> {
    const entry = this.catalog[cardId];
    const delay = this.delayFor(cardId, quality);
    const seq = this.nextRequestSeq++;
    const startedAt = this.now();

    if (signal.aborted) {
      return Promise.reject(new MockAbortError());
    }

    return new Promise<FetchResult>((resolve, reject) => {
      const onAbort = () => {
        const job = this.active.get(seq);
        if (job) {
          clearTimeout(job.timer);
          this.active.delete(seq);
        }
        reject(new MockAbortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        this.active.delete(seq);
        signal.removeEventListener('abort', onAbort);

        if (!entry || !this.resourceExists(cardId, quality, resourceName)) {
          reject(new Error(`HTTP 404：资源名已变更（${resourceName}），当前卡片编号仍是 ${cardId}`));
          return;
        }

        const key = this.failKey(cardId, quality);
        const seen = this.failureCounts.get(key) ?? 0;
        const needFail = entry.failFirstTimes != null && seen < entry.failFirstTimes;
        this.failureCounts.set(key, seen + 1);
        if (needFail) {
          reject(
            new Error(
              `HTTP 500：模拟服务暂时不可用（第 ${seen + 1}/${entry.failFirstTimes} 次失败，之后会恢复）`,
            ),
          );
          return;
        }

        const img = generateImage(cardId, this.batchId, quality);
        resolve({
          ...img,
          delayMs: this.now() - startedAt,
          resourceName,
        });
      }, delay);

      this.active.set(seq, { timer, signal, onAbort });
    });
  }

  /** 当前仍在模拟传输中的请求数（主要给调试 / 测试用） */
  inflightCount(): number {
    return this.active.size;
  }
}

import type { MockNetwork } from './mock/network';
import type {
  AcquireOptions,
  CardCatalog,
  LoadContext,
  LoadEvent,
  LoadEventType,
  LoadStats,
  Quality,
} from './types';

export interface CachedResource {
  dataUrl: string;
  width: number;
  height: number;
  resourceName: string;
  batchId: string;
  cachedAt: number;
}

interface QueueEntry {
  key: string;
  cardId: string;
  batchId: string;
  quality: Quality;
  context: LoadContext;
  reason: string;
  holder: string;
  controller: AbortController;
  enqueuedAt: number;
  requestId: number | null;
  /** 发起时清单里的资源名，回包时用它做归属校验（资源可能已改名） */
  resourceName: string;
  /** 同步标记：abort 后立即置位，防止快速重入时合并到已取消的条目 */
  cancelled: boolean;
}

export interface SlotSnapshot {
  phase: string;
  queueAhead: number;
  reason: string;
  error: string | null;
  requestId: number | null;
  fromCache: boolean;
}

const CONTEXT_PRIORITY: Record<LoadContext, number> = {
  detail: 0,
  grid: 1,
  prefetch: 2,
};

const MAX_EVENTS = 600;

/**
 * 加载管理器（与 React 解耦，可单测）：
 * - 全局并发上限可调，超出部分排队，按 详情 > 网格 > 预取 排序
 * - 每个 (卡片, 档位) 同一时刻只有一个在途请求；同卡片高清优先于其他预取
 * - AbortSignal 支持滚远 / 切分组 / 省流切换时取消，回包做归属校验
 * - 缓存按 批次+卡片+档位+资源名 做 key，改名 / 换批次不会命中旧缓存
 * - 全量事件流解释每次 保留 / 排队 / 取消 / 丢弃 的原因
 */
export class LoadManager {
  private network: MockNetwork;
  private concurrency = 3;
  private dataSaver = false;

  private queue: QueueEntry[] = [];
  private inflight = new Map<string, QueueEntry>();
  private cache = new Map<string, CachedResource>();
  /** slot 状态机：key = `${cardId}:${quality}` */
  private slots = new Map<string, SlotSnapshot>();
  private holders = new Map<string, Set<string>>();
  private events: LoadEvent[] = [];
  private eventSeq = 1;
  private stats = { completed: 0, errors: 0, cancelled: 0, staleDropped: 0 };
  private now: () => number;
  private listeners = new Set<() => void>();

  constructor(network: MockNetwork, now: () => number = () => performance.now()) {
    this.network = network;
    this.now = now;
  }

  // ---------- 订阅 ----------

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.listeners.forEach((fn) => fn());
  }

  // ---------- 配置 ----------

  setConcurrency(n: number): void {
    const next = Math.max(1, Math.min(8, Math.round(n)));
    if (next === this.concurrency) return;
    this.concurrency = next;
    this.log('info', '', 'low', 'grid', `并发上限调整为 ${next}`, null);
    this.pump();
  }

  getConcurrency(): number {
    return this.concurrency;
  }

  /**
   * 省流模式：只保留低清，排队 / 在途的高清一律取消，缓存里的高清也清掉。
   * 低清请求不受影响。
   */
  setDataSaver(on: boolean): void {
    if (on === this.dataSaver) return;
    this.dataSaver = on;
    if (on) {
      this.cancelByFilter((e) => e.quality === 'high', '省流模式开启：高清请求取消，仅保留低清样片');
      for (const [key] of this.cache) {
        if (key.endsWith(':high')) {
          this.cache.delete(key);
        }
      }
      this.log('info', '', 'high', 'grid', '省流模式：高清缓存已清除', null);
    } else {
      this.log('info', '', 'low', 'grid', '省流模式关闭：高清加载恢复', null);
    }
    this.pump();
  }

  isDataSaver(): boolean {
    return this.dataSaver;
  }

  // ---------- 缓存 ----------

  private cacheKey(cardId: string, batchId: string, quality: Quality, resourceName: string): string {
    return `${batchId}::${cardId}::${quality}::${resourceName}`;
  }

  getCache(cardId: string, batchId: string, quality: Quality, resourceName: string): CachedResource | undefined {
    return this.cache.get(this.cacheKey(cardId, batchId, quality, resourceName));
  }

  /** 对照模式：清空全部缓存并重置网络失败计数，再跑一遍 */
  clearCacheAndReset(catalog?: Record<string, CardCatalog>): void {
    this.cache.clear();
    if (catalog) {
      this.network.resetCatalog(catalog);
    } else {
      this.network.resetFailureState();
    }
    this.slots.clear();
    this.log('info', '', 'low', 'grid', '对照模式：缓存与失败计数已清空，重新开始', null);
    this.emit();
  }

  // ---------- 持有者注册（滚远自动取消） ----------

  /**
   * 注册持有者。holder 消失（滚出视口 / 切分组 / 关闭详情）时，
   * 只被它持有的请求会被取消；详情打开期间网格 holder 释放也不影响详情。
   */
  registerHolder(holder: string, keys: string[]): () => void {
    for (const key of keys) {
      let set = this.holders.get(key);
      if (!set) {
        set = new Set();
        this.holders.set(key, set);
      }
      set.add(holder);
    }
    return () => this.releaseHolder(holder, keys);
  }

  private releaseHolder(holder: string, keys: string[]): void {
    for (const key of keys) {
      const set = this.holders.get(key);
      if (!set) continue;
      set.delete(holder);
      if (set.size === 0) {
        this.holders.delete(key);
        this.cancelKey(key, '最后一个持有者已释放（滚出视口 / 切分组 / 关闭详情）');
      }
    }
  }

  /** 切分组：取消所有只被网格持有的条目，详情 / 预取不受牵连（它们有独立 holder） */
  releaseHolderPrefix(prefix: string, reason: string): void {
    const targets = new Set<string>();
    for (const [holder, set] of [...this.holders]) {
      if (holder.startsWith(prefix)) {
        for (const key of set) targets.add(key);
        this.holders.delete(holder);
      }
    }
    for (const key of targets) {
      const set = this.holders.get(key);
      if (!set || set.size === 0) {
        this.holders.delete(key);
        this.cancelKey(key, reason);
      }
    }
  }

  /** 换批次：上一批的全部 holder 失效，在途 / 排队请求一律取消 */
  releaseAllForBatch(reason: string): void {
    const keys = [...this.holders.values()].flatMap((set) => [...set]);
    this.holders.clear();
    for (const key of new Set(keys)) {
      this.cancelKey(key, reason);
    }
  }

  // ---------- 主入口 ----------

  /**
   * 请求一张图。返回当前缓存（命中时）或 null（未命中则进入排队 / 加载）。
   * 未命中时组件通过 subscribe + getSlot 观察状态变化。
   * 取消只走 holder 生命周期（registerHolder 的释放函数），
   * 不直接监听组件 AbortSignal，避免卸载时误取消其他持有者仍在用的请求。
   */
  acquire(opts: AcquireOptions): CachedResource | null {
    const { cardId, batchId, quality, context, reason, holder } = opts;
    const key = `${cardId}:${quality}`;

    if (this.dataSaver && quality === 'high') {
      this.setSlot(key, {
        phase: 'cancelled',
        queueAhead: 0,
        reason: '省流模式中：高清被拦截，只展示低清样片',
        error: null,
        requestId: null,
        fromCache: false,
      });
      this.log('cancel-queue', cardId, quality, context, '省流拦截：未发起高清请求', null);
      return null;
    }

    const resourceName = this.currentResourceName(cardId, quality);
    if (!resourceName) {
      this.setSlot(key, {
        phase: 'error',
        queueAhead: 0,
        reason: '资源目录中找不到该条目',
        error: 'catalog miss',
        requestId: null,
        fromCache: false,
      });
      return null;
    }

    const cached = this.getCache(cardId, batchId, quality, resourceName);
    if (cached) {
      const contextLabel = context === 'grid' ? '重新进入视口' : context === 'detail' ? '详情打开' : '预取';
      this.setSlot(key, {
        phase: 'loaded',
        queueAhead: 0,
        reason: `直接复用已有缓存（${contextLabel}）`,
        error: null,
        requestId: null,
        fromCache: true,
      });
      this.log('cache-hit', cardId, quality, context, `复用已缓存样片：${resourceName}`, null);
      return cached;
    }

    const existing = this.inflight.get(key) ?? this.queue.find((e) => e.key === key);
    if (existing) {
      // 同 key 已有请求：详情要看时把在途/排队请求升级为详情优先级
      const prevContext = existing.context;
      existing.context = context;
      existing.reason = reason;
      this.log(
        'request',
        cardId,
        quality,
        context,
        `请求合并：沿用${prevContext === context ? '' : ` ${prevContext} → ${context}`}的在途请求`,
        null,
      );
      if (this.queue.includes(existing)) this.sortQueue();
      this.pump();
      return null;
    }

    const entry: QueueEntry = {
      key,
      cardId,
      batchId,
      quality,
      context,
      reason,
      holder,
      controller: new AbortController(),
      enqueuedAt: this.now(),
      requestId: null,
      resourceName,
      cancelled: false,
    };
    this.queue.push(entry);
    const requestId = this.eventSeq;
    this.setSlot(key, {
      phase: 'queued',
      queueAhead: this.queueAhead(entry),
      reason: `排队中：${reason}`,
      error: null,
      requestId,
      fromCache: false,
    });
    this.log('queued', cardId, quality, context, reason, requestId);
    this.pump();
    return null;
  }

  /** 单卡重试：只重发这一个 slot，不动其他在途请求，详情继续看不受影响 */
  retry(cardId: string, quality: Quality, context: LoadContext, holder: string): void {
    const key = `${cardId}:${quality}`;
    if (this.inflight.has(key)) {
      this.log('info', cardId, quality, context, '该请求仍在传输中，无需重试', null);
      return;
    }
    this.queue = this.queue.filter((e) => e.key !== key);
    this.log('retry', cardId, quality, context, '手动重试该图片', null);
    this.acquire({
      cardId,
      batchId: this.currentBatchIdFor(cardId),
      quality,
      context,
      reason: '手动重试',
      holder,
    });
  }

  /**
   * 刷新资源目录（改名条目切到新资源名）：
   * - 改名卡片的排队 / 在途旧名请求立即取消，事件里写明“资源名变更”
   * - 缓存按资源名隔离，旧名缓存不会被新名命中
   * 返回变更的卡片编号，调用方据此触发组件重新 acquire。
   */
  refreshManifest(): string[] {
    const changed = this.network.refreshManifest();
    if (changed.length === 0) return changed;
    const changedSet = new Set(changed);
    this.cancelByFilter(
      (e) => changedSet.has(e.cardId),
      '资源目录已刷新：旧资源名请求取消，将按新资源名重新加载（卡片编号不变）',
    );
    for (const cardId of changed) {
      this.log(
        'info',
        cardId,
        'low',
        'grid',
        `清单更新：${cardId} 编号不变，资源名已切换到当前目录`,
        null,
      );
    }
    this.pump();
    return changed;
  }

  // ---------- 队列调度 ----------

  private pump(): void {
    this.sortQueue();
    while (this.inflight.size < this.concurrency && this.queue.length > 0) {
      const entry = this.queue.shift()!;
      if (this.dataSaver && entry.quality === 'high') {
        this.finishCancelled(entry, '省流模式开启：排队中的高清请求被移除');
        continue;
      }
      this.start(entry);
    }
    this.refreshQueueAhead();
    this.emit();
  }

  private sortQueue(): void {
    this.queue.sort((a, b) => {
      const p = CONTEXT_PRIORITY[a.context] - CONTEXT_PRIORITY[b.context];
      if (p !== 0) return p;
      // 同上下文：当前详情卡片的高清排在其他预取前面
      if (a.context === 'prefetch' && b.context === 'prefetch') return a.enqueuedAt - b.enqueuedAt;
      return a.enqueuedAt - b.enqueuedAt;
    });
  }

  private queueAhead(entry: QueueEntry): number {
    const idx = this.queue.indexOf(entry);
    return idx < 0 ? 0 : idx;
  }

  private refreshQueueAhead(): void {
    this.queue.forEach((entry, idx) => {
      const slot = this.slots.get(entry.key);
      if (slot && slot.phase === 'queued' && slot.queueAhead !== idx) {
        slot.queueAhead = idx;
      }
    });
  }

  private start(entry: QueueEntry): void {
    this.inflight.set(entry.key, entry);
    const resourceName = entry.resourceName;
    const requestId = this.eventSeq;
    entry.requestId = requestId;
    this.setSlot(entry.key, {
      phase: 'loading',
      queueAhead: 0,
      reason: `传输中（${entry.context} 优先级）：${entry.reason}`,
      error: null,
      requestId,
      fromCache: false,
    });
    this.log('start', entry.cardId, entry.quality, entry.context, `开始请求 ${resourceName}`, requestId);

    this.network
      .fetchImage(entry.cardId, entry.quality, resourceName, entry.controller.signal)
      .then((res: { dataUrl: string; width: number; height: number; delayMs: number; resourceName: string }) =>
        this.onComplete(entry, resourceName, requestId, res),
      )
      .catch((err: unknown) => this.onError(entry, resourceName, requestId, err));
  }

  private onComplete(
    entry: QueueEntry,
    requestedResource: string,
    requestId: number,
    res: { dataUrl: string; width: number; height: number; delayMs: number; resourceName: string },
  ): void {
    if (entry.cancelled) return; // 已在 abort 时同步收尾
    this.inflight.delete(entry.key);

    // 归属校验 1：slot 已不属于这次请求（被更新的请求取代 / 已清除）
    const slot = this.slots.get(entry.key);
    if (!slot || slot.requestId !== requestId) {
      this.stats.staleDropped++;
      this.log('stale', entry.cardId, entry.quality, entry.context, '回包到达但请求代次已过期，丢弃', requestId);
      this.pump();
      return;
    }

    // 归属校验 2：资源名变了（改名条目）或批次变了，回包内容不能给当前卡片用
    const currentName = this.currentResourceName(entry.cardId, entry.quality);
    if (currentName !== requestedResource || !this.network.resourceExists(entry.cardId, entry.quality, requestedResource)) {
      this.stats.staleDropped++;
      this.log(
        'stale',
        entry.cardId,
        entry.quality,
        entry.context,
        `回包资源 ${requestedResource} 已不属于当前卡片（现名 ${currentName ?? '?'}），丢弃`,
        requestId,
      );
      this.pump();
      return;
    }

    this.cache.set(this.cacheKey(entry.cardId, entry.batchId, entry.quality, requestedResource), {
      dataUrl: res.dataUrl,
      width: res.width,
      height: res.height,
      resourceName: requestedResource,
      batchId: entry.batchId,
      cachedAt: this.now(),
    });
    this.stats.completed++;
    this.setSlot(entry.key, {
      phase: 'loaded',
      queueAhead: 0,
      reason: `加载完成，耗时 ${Math.round(res.delayMs)}ms，已写入缓存`,
      error: null,
      requestId,
      fromCache: false,
    });
    this.log('complete', entry.cardId, entry.quality, entry.context, `完成（${Math.round(res.delayMs)}ms）→ 缓存`, requestId);
    this.pump();
  }

  private onError(entry: QueueEntry, requestedResource: string, requestId: number, err: unknown): void {
    if (entry.cancelled) return; // abort 的收尾已在 cancelKey 同步完成
    this.inflight.delete(entry.key);
    const message = err instanceof Error ? err.message : String(err);

    if (err instanceof Error && err.name === 'AbortError') {
      // 理论上不会走到（abort 已同步处理），兜底保留
      this.stats.cancelled++;
      this.setSlot(entry.key, {
        phase: 'cancelled',
        queueAhead: 0,
        reason: '请求已取消',
        error: null,
        requestId,
        fromCache: false,
      });
      this.log('cancel-inflight', entry.cardId, entry.quality, entry.context, `在途请求取消：${requestedResource}`, requestId);
      this.pump();
      return;
    }

    this.stats.errors++;
    this.setSlot(entry.key, {
      phase: 'error',
      queueAhead: 0,
      reason: '加载失败，可单卡重试',
      error: message,
      requestId,
      fromCache: false,
    });
    this.log('error', entry.cardId, entry.quality, entry.context, message, requestId);
    this.pump();
  }

  private finishCancelled(entry: QueueEntry, reason: string): void {
    this.setSlot(entry.key, {
      phase: 'cancelled',
      queueAhead: 0,
      reason,
      error: null,
      requestId: null,
      fromCache: false,
    });
    this.log('cancel-queue', entry.cardId, entry.quality, entry.context, reason, null);
  }

  private cancelKey(key: string, reason: string): void {
    const queuedIdx = this.queue.findIndex((e) => e.key === key);
    if (queuedIdx >= 0) {
      const [entry] = this.queue.splice(queuedIdx, 1);
      entry.cancelled = true;
      this.finishCancelled(entry, reason);
      this.refreshQueueAhead();
      this.emit();
      this.pump();
      return;
    }
    const inflight = this.inflight.get(key);
    if (inflight && !inflight.cancelled) {
      inflight.cancelled = true;
      this.inflight.delete(key);
      inflight.controller.abort();
      this.stats.cancelled++;
      const requestId = inflight.requestId;
      this.setSlot(key, {
        phase: 'cancelled',
        queueAhead: 0,
        reason,
        error: null,
        requestId,
        fromCache: false,
      });
      const resourceName = this.currentResourceName(inflight.cardId, inflight.quality) ?? '?';
      this.log('cancel-inflight', inflight.cardId, inflight.quality, inflight.context, `在途请求取消：${resourceName}（${reason}）`, requestId);
      this.pump();
    }
  }

  private cancelByFilter(predicate: (e: QueueEntry) => boolean, reason: string): void {
    const queued = this.queue.filter(predicate);
    this.queue = this.queue.filter((e) => !predicate(e));
    queued.forEach((e) => {
      e.cancelled = true;
      this.finishCancelled(e, reason);
    });
    for (const e of [...this.inflight.values()]) {
      if (predicate(e)) {
        e.cancelled = true;
        this.inflight.delete(e.key);
        e.controller.abort();
        this.stats.cancelled++;
        this.setSlot(e.key, {
          phase: 'cancelled',
          queueAhead: 0,
          reason,
          error: null,
          requestId: e.requestId,
          fromCache: false,
        });
        this.log('cancel-inflight', e.cardId, e.quality, e.context, reason, e.requestId);
      }
    }
    this.refreshQueueAhead();
    this.emit();
    this.pump();
  }

  // ---------- 读模型 ----------

  getSlot(cardId: string, quality: Quality): SlotSnapshot {
    return (
      this.slots.get(`${cardId}:${quality}`) ?? {
        phase: 'idle',
        queueAhead: 0,
        reason: '尚未进入加载范围',
        error: null,
        requestId: null,
        fromCache: false,
      }
    );
  }

  getEvents(): LoadEvent[] {
    return this.events;
  }

  getStats(): LoadStats {
    return {
      queued: this.queue.length,
      inflight: this.inflight.size,
      cached: this.cache.size,
      errors: this.stats.errors,
      completed: this.stats.completed,
      cancelled: this.stats.cancelled,
      staleDropped: this.stats.staleDropped,
    };
  }

  // ---------- 目录桥接 ----------

  /** 当前批次下卡片某档位的有效资源名（改名后返回新名） */
  resourceNameFor(cardId: string, quality: Quality): string | null {
    return this.network.resourceNameFor(cardId, quality);
  }

  /** 当前批次是否还有清单滞后的改名条目（控制按钮置灰用） */
  hasPendingRenames(): boolean {
    return this.network.hasPendingRenames();
  }

  private currentResourceName(cardId: string, quality: Quality): string | null {
    return this.network.resourceNameFor(cardId, quality);
  }

  private currentBatchIdFor(_cardId: string): string {
    return this.network.currentBatchId();
  }

  // ---------- 内部工具 ----------

  private setSlot(key: string, snapshot: SlotSnapshot): void {
    this.slots.set(key, snapshot);
  }

  private log(type: LoadEventType, cardId: string, quality: Quality, context: LoadContext, message: string, requestId: number | null): void {
    this.events.unshift({
      id: this.eventSeq++,
      time: this.now(),
      type,
      cardId,
      quality,
      context,
      message,
      requestId,
    });
    if (this.events.length > MAX_EVENTS) this.events.length = MAX_EVENTS;
  }
}

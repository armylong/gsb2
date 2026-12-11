import type { StackPayload, WorkerInMsg, WorkerOutMsg } from './protocol';
import ParseWorker from './parse.worker?worker';

export interface ReviewCallbacks {
  onProgress(percent: number, parsed: number, bytesLoaded: number, bytesTotal: number): void;
  onReady(payload: StackPayload): void;
  onError(message: string): void;
  // 已被新会话取代（退出 / 切班）后任何迟到事件都会触发它，便于在页面上证明“晚到不覆盖”
  onStale(reason: string): void;
}

export interface ReviewStartOptions {
  shiftId: string;
}

function apiBase(): string {
  // 两个构建版本挂在 /v1 /v2，但 API 只有一套：统一回到站点根。
  return `${location.origin}/api`;
}

/**
 * 一次复盘加载的完整生命周期。
 * 每个实例持有单调 epoch；teardown() 之后 fetch abort、worker terminate，
 * 所有迟到的网络/worker 回调先对 epoch，不匹配只报 stale，绝不触碰新班次的视图。
 */
export class ReviewSession {
  readonly shiftId: string;
  private epoch = 0;
  private worker: Worker | null = null;
  private controller: AbortController | null = null;
  private torn = false;
  private cb: ReviewCallbacks;

  constructor(opts: ReviewStartOptions, cb: ReviewCallbacks) {
    this.shiftId = opts.shiftId;
    this.cb = cb;
  }

  async start(linkProfile: string): Promise<void> {
    const myEpoch = ++this.epoch;
    this.controller = new AbortController();
    const worker = new ParseWorker();
    this.worker = worker;

    worker.onmessage = (ev: MessageEvent<WorkerOutMsg>) => {
      if (this.epoch !== myEpoch) {
        this.cb.onStale(`worker ${ev.data.type}（epoch=${myEpoch} 已失效）`);
        return;
      }
      const msg = ev.data;
      if (msg.type === 'progress') {
        this.cb.onProgress(-1, msg.parsed, 0, 0);
      } else if (msg.type === 'error') {
        this.cb.onError(msg.message);
      } else {
        this.cb.onReady({
          ids: msg.ids,
          slots: msg.slots,
          times: msg.times,
          dims: msg.dims,
          gridW: msg.gridW,
          gridD: msg.gridD,
          count: msg.count,
        });
      }
    };
    worker.onerror = (ev) => {
      if (this.epoch !== myEpoch) {
        this.cb.onStale(`worker error（epoch=${myEpoch} 已失效）`);
        return;
      }
      this.cb.onError(ev.message || '解析 Worker 异常');
    };

    const url = `${apiBase()}/stream?shift=${encodeURIComponent(this.shiftId)}&profile=${encodeURIComponent(linkProfile)}`;
    try {
      const resp = await fetch(url, { signal: this.controller.signal });
      if (this.epoch !== myEpoch) {
        this.cb.onStale('fetch 响应晚到（会话已切换）');
        return;
      }
      if (!resp.ok || !resp.body) throw new Error(`服务端返回 ${resp.status}`);

      const total = Number(resp.headers.get('X-Total-Bytes') || 0);
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let loaded = 0;
      let lastUi = 0;

      for (;;) {
        const { value, done } = await reader.read();
        if (this.epoch !== myEpoch) {
          this.cb.onStale('流数据晚到（会话已切换）');
          try {
            await reader.cancel();
          } catch {
            /* 忽略 */
          }
          return;
        }
        if (done) break;
        loaded += value.byteLength;
        const text = decoder.decode(value, { stream: true });
        const wmsg: WorkerInMsg = { type: 'chunk', data: text };
        worker.postMessage(wmsg);
        const now = performance.now();
        if (now - lastUi > 200) {
          lastUi = now;
          this.cb.onProgress(total ? (loaded / total) * 100 : -1, -1, loaded, total);
        }
      }
      if (this.epoch !== myEpoch) {
        this.cb.onStale('流结束晚到（会话已切换）');
        return;
      }
      const tail = decoder.decode();
      if (tail) worker.postMessage({ type: 'chunk', data: tail } satisfies WorkerInMsg);
      worker.postMessage({ type: 'end' } satisfies WorkerInMsg);
    } catch (err) {
      if (this.epoch !== myEpoch) {
        this.cb.onStale('fetch 异常晚到（会话已切换）');
        return;
      }
      if ((err as Error).name === 'AbortError') return; // 主动退出，不报错
      this.cb.onError((err as Error).message || '加载失败');
    }
  }

  /** 退出或切班时调用：断流 + 杀 Worker，旧场景在后台没有任何可继续的工作。 */
  teardown(): void {
    if (this.torn) return;
    this.torn = true;
    this.epoch++;
    this.controller?.abort();
    this.controller = null;
    this.worker?.terminate();
    this.worker = null;
  }

  get isTorn(): boolean {
    return this.torn;
  }
}

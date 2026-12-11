// GraphWorkerClient：管理布局 Worker 生命周期与请求-回复路由。
// 每次图形展开新建一个客户端（新建 Worker），关闭时 terminate —— 多轮开关后
// 不会残留 Worker、消息监听或待决 Promise。

import type { RelationEdge } from '../core/types';
import { perf } from '../core/perf';
import type {
  ComputeWorkerMessage,
  GraphViewData,
  InitWorkerMessage,
  WorkerReply,
} from './protocol';

interface Pending {
  resolve: (view: GraphViewData) => void;
  reject: (err: Error) => void;
}

export class GraphWorkerClient {
  private readonly worker: Worker;
  private readonly readyPromise: Promise<void>;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  private terminated = false;

  constructor(edges: RelationEdge[]) {
    perf.counters.workersCreated++;
    // Vite 会把 graph-worker.ts 单独打包为 worker chunk，仅在此处实例化时请求
    this.worker = new Worker(new URL('./graph-worker.ts', import.meta.url), {
      type: 'module',
      name: 'lineage-graph-layout',
    });
    this.worker.onmessage = (ev: MessageEvent<WorkerReply>) => this.handleMessage(ev.data);
    this.worker.onerror = (ev) => {
      const err = new Error(ev.message || 'graph worker error');
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
    this.readyPromise = this.postInit(edges);
  }

  whenReady(): Promise<void> {
    return this.readyPromise;
  }

  private postInit(edges: RelationEdge[]): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const onMessage = (ev: MessageEvent<WorkerReply>) => {
        const reply = ev.data;
        if (reply.kind === 'ready') {
          this.worker.removeEventListener('message', onMessage);
          resolve();
        } else if (reply.kind === 'error') {
          this.worker.removeEventListener('message', onMessage);
          reject(new Error(reply.message));
        }
      };
      this.worker.addEventListener('message', onMessage);
      const init: InitWorkerMessage = { kind: 'init', edges };
      this.worker.postMessage(init);
    });
  }

  compute(params: Omit<ComputeWorkerMessage, 'kind' | 'reqId'>): Promise<GraphViewData> {
    if (this.terminated) return Promise.reject(new Error('worker client terminated'));
    const reqId = ++this.seq;
    const promise = new Promise<GraphViewData>((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject });
    });
    const message: ComputeWorkerMessage = { kind: 'compute', reqId, ...params };
    this.worker.postMessage(message);
    return promise;
  }

  private handleMessage(reply: WorkerReply): void {
    if (reply.kind === 'view') {
      const p = this.pending.get(reply.view.reqId);
      if (p) {
        this.pending.delete(reply.view.reqId);
        p.resolve(reply.view);
      }
    } else if (reply.kind === 'error' && reply.reqId != null) {
      const p = this.pending.get(reply.reqId);
      if (p) {
        this.pending.delete(reply.reqId);
        p.reject(new Error(reply.message));
      }
    }
  }

  terminate(): void {
    if (this.terminated) return;
    this.terminated = true;
    perf.counters.workersTerminated++;
    for (const p of this.pending.values()) p.reject(new Error('graph worker terminated'));
    this.pending.clear();
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();
  }
}

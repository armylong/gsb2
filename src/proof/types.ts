/** 校样插件演示的共享类型定义 */

export type ProofVersion = 'buggy' | 'fixed';
export type ResourceId = 'seal-engine' | 'seal-assets';
export type ProofState = 'idle' | 'loading' | 'ready' | 'stalled' | 'disposed';
export type StampStatus = 'pending' | 'fulfilled' | 'dropped';
export type SealId = 'contract' | 'finance';
export type TimelineLevel = 'info' | 'warn' | 'error' | 'ok';

/** 一次盖章请求 / 已落章记录 */
export interface StampRequest {
  reqId: string;
  sealId: SealId;
  /** 相对文稿纸张的百分比坐标，字号变化后仍锚定同一位置 */
  xPct: number;
  yPct: number;
  status: StampStatus;
  createdAt: number;
  fulfilledAt?: number;
}

/** 落章时回传给宿主编排层的信息 */
export interface FulfillInfo {
  reqId: string;
  sealId: SealId;
}

export interface ResourcePayload {
  id: ResourceId;
  name: string;
  version: string;
  [key: string]: unknown;
}

export interface TimelineEvent {
  seq: number;
  t: number;
  level: TimelineLevel;
  message: string;
  reqId?: string;
}

export interface ResourceTiming {
  startedAt?: number;
  downloadedAt?: number;
  delayMs: number;
}

export interface ProofOptions {
  engineDelayMs: number;
  assetsDelayMs: number;
  timeline: Timeline;
  onFulfill: (info: FulfillInfo) => void;
  onDrop: (reqId: string) => void;
}

export interface SealProof {
  readonly version: ProofVersion;
  getState(): ProofState;
  stamp(request: StampRequest): void;
  setSeal(sealId: SealId): void;
  getSeal(): SealId;
  getStamps(): readonly StampRequest[];
  teardown(): void;
}

/** 极简时间线：宿主编排层与插件内部共用，事件同时镜像到 console */
export class Timeline {
  private events: TimelineEvent[] = [];
  private seq = 0;
  private listeners = new Set<(e: TimelineEvent) => void>();

  emit(level: TimelineLevel, message: string, reqId?: string): void {
    const event: TimelineEvent = { seq: ++this.seq, t: performance.now(), level, message, reqId };
    this.events.push(event);
    const consoleMsg = `[校样时间线 #${event.seq} +${event.t.toFixed(0)}ms] ${message}`;
    if (level === 'error') console.error(consoleMsg);
    else if (level === 'warn') console.warn(consoleMsg);
    else console.log(consoleMsg);
    this.listeners.forEach((fn) => fn(event));
  }

  all(): readonly TimelineEvent[] {
    return this.events;
  }

  subscribe(fn: (e: TimelineEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

/** 持久化到 localStorage 的样稿结构 */
export interface SavedDraft {
  savedAt: string;
  fontSizePx: number;
  activeSeal: SealId;
  stamps: Array<{
    reqId: string;
    sealId: SealId;
    xPct: number;
    yPct: number;
    status: StampStatus;
  }>;
}

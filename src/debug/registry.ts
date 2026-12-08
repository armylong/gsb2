// 全局运行时注册表：
//  - 记录当前存活的 3D 会话与 rAF 绘制循环数量（供页面 HUD 与真实浏览器核验）
//  - 汇总逐帧间隔 / 绘制耗时
//  - 保留最近的生命周期事件，便于排查竞态与上下文恢复
// 本模块不依赖 WebGL，主入口与懒加载舞台都可以安全引用。

export interface FrameStats {
  samples: number;
  fps: number;
  intervalAvgMs: number;
  intervalP50Ms: number;
  intervalP95Ms: number;
  intervalMaxMs: number;
  renderAvgMs: number;
  renderP95Ms: number;
  renderMaxMs: number;
}

export interface LifecycleEvent {
  t: number;
  type:
    | 'open-intent'
    | 'open-imported'
    | 'open-ready'
    | 'open-aborted'
    | 'open-error'
    | 'close'
    | 'session-register'
    | 'session-dispose'
    | 'loop-start'
    | 'loop-stop'
    | 'context-created'
    | 'context-lost'
    | 'context-restored'
    | 'context-error';
  materialId?: string;
  detail?: string;
}

export interface TrackedSession {
  readonly id: string;
  readonly materialId: string;
  frameCount: number;
  loopActive: boolean;
  contextLost: boolean;
  getStats(): FrameStats;
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1));
  return sortedAsc[idx];
}

/** 逐帧计量：rAF 间隔反映主线程/合成节奏，renderMs 只统计 GL 绘制段 */
export class FrameMeter {
  private intervals: number[] = [];
  private renderTimes: number[] = [];
  private lastNow = 0;
  private readonly capacity = 300;

  tick(now: number, renderMs: number): void {
    if (this.lastNow > 0) {
      const dt = now - this.lastNow;
      // 切后台 / 断点造成的大间隔不参与帧率分布
      if (dt > 0 && dt < 250) this.intervals.push(dt);
    }
    this.lastNow = now;
    if (renderMs >= 0) this.renderTimes.push(renderMs);
    if (this.intervals.length > this.capacity) this.intervals.splice(0, this.intervals.length - this.capacity);
    if (this.renderTimes.length > this.capacity) this.renderTimes.splice(0, this.renderTimes.length - this.capacity);
  }

  reset(): void {
    this.intervals = [];
    this.renderTimes = [];
    this.lastNow = 0;
  }

  stats(): FrameStats {
    const iv = [...this.intervals].sort((a, b) => a - b);
    const rt = [...this.renderTimes].sort((a, b) => a - b);
    const avg = iv.length ? iv.reduce((s, v) => s + v, 0) / iv.length : 0;
    const renderAvg = rt.length ? rt.reduce((s, v) => s + v, 0) / rt.length : 0;
    return {
      samples: this.intervals.length,
      fps: avg > 0 ? 1000 / avg : 0,
      intervalAvgMs: avg,
      intervalP50Ms: percentile(iv, 50),
      intervalP95Ms: percentile(iv, 95),
      intervalMaxMs: iv.length ? iv[iv.length - 1] : 0,
      renderAvgMs: renderAvg,
      renderP95Ms: percentile(rt, 95),
      renderMaxMs: rt.length ? rt[rt.length - 1] : 0,
    };
  }
}

interface RegistryCounters {
  openIntents: number;
  sessionsCreated: number;
  sessionsDisposed: number;
  loopsStarted: number;
  loopsCancelled: number;
  contextsCreated: number;
  contextsDisposed: number;
  contextsLost: number;
  contextsRestored: number;
  contextErrors: number;
}

class RuntimeRegistry {
  readonly sessions = new Map<string, TrackedSession>();
  readonly events: LifecycleEvent[] = [];
  counters: RegistryCounters = {
    openIntents: 0,
    sessionsCreated: 0,
    sessionsDisposed: 0,
    loopsStarted: 0,
    loopsCancelled: 0,
    contextsCreated: 0,
    contextsDisposed: 0,
    contextsLost: 0,
    contextsRestored: 0,
    contextErrors: 0,
  };
  /** 测试钩子：在纹理/初始化检查点插入额外延迟（毫秒），用于稳定复现“初始化中退出” */
  debug = { slowInitMs: 0 };
  glRenderer = '';
  glVersion = '';

  log(type: LifecycleEvent['type'], materialId?: string, detail?: string): void {
    this.events.push({ t: performance.now(), type, materialId, detail });
    if (this.events.length > 400) this.events.splice(0, this.events.length - 400);
  }

  registerSession(session: TrackedSession): void {
    this.sessions.set(session.id, session);
    this.counters.sessionsCreated += 1;
    this.log('session-register', session.materialId, session.id);
  }

  unregisterSession(session: TrackedSession): void {
    this.sessions.delete(session.id);
    this.counters.sessionsDisposed += 1;
    this.log('session-dispose', session.materialId, session.id);
  }

  markLoopStart(session: TrackedSession): void {
    session.loopActive = true;
    this.counters.loopsStarted += 1;
    this.log('loop-start', session.materialId, session.id);
  }

  markLoopStop(session: TrackedSession): void {
    if (session.loopActive) {
      session.loopActive = false;
      this.counters.loopsCancelled += 1;
    }
    this.log('loop-stop', session.materialId, session.id);
  }

  get activeLoopCount(): number {
    let n = 0;
    this.sessions.forEach((s) => {
      if (s.loopActive) n += 1;
    });
    return n;
  }

  noteContextCreated(rendererName: string, version: string): void {
    this.counters.contextsCreated += 1;
    this.glRenderer = rendererName;
    this.glVersion = version;
    this.log('context-created');
  }

  noteContextDisposed(): void {
    this.counters.contextsDisposed += 1;
  }

  noteContextLost(materialId?: string): void {
    this.counters.contextsLost += 1;
    this.log('context-lost', materialId);
  }

  noteContextRestored(materialId?: string): void {
    this.counters.contextsRestored += 1;
    this.log('context-restored', materialId);
  }

  noteContextError(detail: string): void {
    this.counters.contextErrors += 1;
    this.log('context-error', undefined, detail);
  }

  snapshot() {
    return {
      counters: { ...this.counters },
      activeLoops: this.activeLoopCount,
      aliveSessions: this.sessions.size,
      glRenderer: this.glRenderer,
      glVersion: this.glVersion,
      slowInitMs: this.debug.slowInitMs,
      sessions: [...this.sessions.values()].map((s) => ({
        id: s.id,
        materialId: s.materialId,
        frameCount: s.frameCount,
        loopActive: s.loopActive,
        contextLost: s.contextLost,
        stats: s.getStats(),
      })),
      events: [...this.events].slice(-120),
    };
  }
}

export const registry = new RuntimeRegistry();

/** 供懒加载模块在初始化检查点使用的可中止等待 */
export async function checkpoint(signal: AbortSignal): Promise<void> {
  if (registry.debug.slowInitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, registry.debug.slowInitMs));
  }
  // 让浏览器有机会先绘制 loading 状态
  await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  if (signal.aborted) {
    throw new InitAbortedError();
  }
}

export class InitAbortedError extends Error {
  constructor() {
    super('swatch initialization aborted');
    this.name = 'InitAbortedError';
  }
}

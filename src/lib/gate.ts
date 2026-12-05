/**
 * 与 React 无关的竞态安全原语（对应需求 4）。
 *
 * 关键事实：真实的动画 / 定时器完成通知不会因为我们发起了新操作而自动消失。
 * 因此本模块的策略是「代际令牌 + 只认当前代际」：
 * - 每次操作 `begin()` 让通道代际 +1，此前安排的完成通知全部过期；
 * - 过期通知触发时只调用 `onStale`（写入状态记录），绝不调用 `onSettle`，
 *   从结构上保证「旧动画的完成通知不能收掉新展开的内容」；
 * - 新操作不会取消旧通知，这样连点 / 反向时过期通知会真实到达并被记录，
 *   演示与自测都能看到守卫确实在工作；
 * - `landCurrent` 用于「动画进行到一半切换为零时长剖面」：取消当前代际
 *   尚未触发的完成通知并立即结算，给当前操作一个明确落点；
 * - `invalidate` 用于重置 / 卸载：取消全部待发通知并作废旧代际。
 *
 * 时钟 / 调度器可注入，`scripts/engine-selfcheck.ts` 用假时钟做确定性验证。
 */

export type TimerHandle = unknown;
export type FrameHandle = number;

export interface Scheduler {
  now(): number;
  setTimeout(cb: () => void, ms: number): TimerHandle;
  clearTimeout(id: TimerHandle): void;
  requestFrame(cb: (now: number) => void): FrameHandle;
  cancelFrame(id: FrameHandle): void;
}

export const browserScheduler: Scheduler = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  requestFrame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
};

export type SettleReason = 'complete' | 'instant' | 'mode-switch';

export interface ChannelHooks {
  /** 仅当完成通知携带的代际仍是当前代际时调用 —— 唯一允许写落点的入口。 */
  onSettle: (gen: number, reason: SettleReason) => void;
  /** 过期通知到达：只记录，不允许改状态。 */
  onStale?: (staleGen: number, currentGen: number) => void;
}

interface PendingRec {
  id: TimerHandle;
  gen: number;
}

export class GuardedChannel {
  private gen = 0;
  private pending = new Set<PendingRec>();

  constructor(
    private readonly sched: Scheduler = browserScheduler,
    private readonly hooks: ChannelHooks = { onSettle: () => {} },
  ) {}

  /** 开启新一代操作，返回新代际；旧通知此后全部过期。 */
  begin(): number {
    this.gen += 1;
    return this.gen;
  }

  currentGen(): number {
    return this.gen;
  }

  /** 为指定代际安排一次完成通知（不取消旧通知）。 */
  schedule(gen: number, ms: number): void {
    const rec: PendingRec = { id: 0, gen };
    rec.id = this.sched.setTimeout(
      () => {
        this.pending.delete(rec);
        if (gen !== this.gen) {
          this.hooks.onStale?.(gen, this.gen);
          return;
        }
        this.hooks.onSettle(gen, ms <= 0 ? 'instant' : 'complete');
      },
      Math.max(0, ms),
    );
    this.pending.add(rec);
  }

  /**
   * 立即结算当前代际（剖面切换到零时长时使用）。
   * 取消当前代际的待发通知；返回是否真的有在飞的通知被提前结算。
   */
  landCurrent(reason: SettleReason = 'mode-switch'): boolean {
    let found = false;
    for (const rec of [...this.pending]) {
      if (rec.gen === this.gen) {
        this.sched.clearTimeout(rec.id);
        this.pending.delete(rec);
        found = true;
      }
    }
    if (found) this.hooks.onSettle(this.gen, reason);
    return found;
  }

  /** 重置 / 卸载：取消所有待发通知（含旧代际）并作废旧代际。 */
  invalidate(): void {
    for (const rec of this.pending) this.sched.clearTimeout(rec.id);
    this.pending.clear();
    this.gen += 1;
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}

export interface TweenSettleInfo {
  token: number;
  target: 0 | 1;
  reason: SettleReason;
  elapsedMs: number;
}

export interface ValueTweenOptions {
  durationFor: (profile: 'full' | 'reduced') => number;
  onUpdate?: (value: number) => void;
  onSettle?: (info: TweenSettleInfo) => void;
  onStale?: (staleToken: number, currentToken: number) => void;
}

interface ActiveRun {
  token: number;
  from: number;
  to: 0 | 1;
  start: number;
  duration: number;
}

/**
 * 0→1 数值补间（设置探针的位移）。rAF 驱动，自带代际校验；
 * `applyProfile` 处理「动画进行到一半切换动效设置」：
 * 新剖面时长为 0 时立即把进行中的补间落到它自己的目标终点，
 * 以 mode-switch 结算，保证当前操作有明确落点，之后可再次播放。
 */
export class ValueTween {
  private token = 0;
  private rafId: FrameHandle | null = null;
  private timerId: TimerHandle | null = null;
  private active: ActiveRun | null = null;
  private value = 0;

  constructor(
    private readonly sched: Scheduler,
    private readonly opts: ValueTweenOptions,
  ) {}

  get currentValue(): number {
    return this.value;
  }

  get isRunning(): boolean {
    return this.active !== null;
  }

  runTo(target: 0 | 1, profile: 'full' | 'reduced'): number {
    this.cancelRun();
    const token = (this.token += 1);
    const duration = this.opts.durationFor(profile);
    const from = this.value;
    this.active = { token, from, to: target, start: this.sched.now(), duration };

    if (duration <= 0) {
      this.value = target;
      this.opts.onUpdate?.(target);
      this.timerId = this.sched.setTimeout(() => this.settle(token, 'instant'), 0);
      return token;
    }

    const frame = (now: number) => {
      const run = this.active;
      if (!run || run.token !== token) return;
      const t = Math.min(1, (now - run.start) / run.duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const v = run.from + (run.to - run.from) * eased;
      this.value = v;
      this.opts.onUpdate?.(v);
      if (t >= 1) {
        this.settle(token, 'complete');
        return;
      }
      this.rafId = this.sched.requestFrame(frame);
    };
    this.rafId = this.sched.requestFrame(frame);
    return token;
  }

  /** 剖面变化时调用；若新剖面为零时长且补间在飞，立即落到目标并提前结算。 */
  applyProfile(profile: 'full' | 'reduced'): boolean {
    const run = this.active;
    if (!run) return false;
    if (this.opts.durationFor(profile) <= 0) {
      this.cancelFrame();
      this.value = run.to;
      this.opts.onUpdate?.(run.to);
      this.settle(run.token, 'mode-switch');
      return true;
    }
    return false;
  }

  reset(): void {
    this.cancelRun();
    this.token += 1;
    this.value = 0;
    this.opts.onUpdate?.(0);
  }

  dispose(): void {
    this.cancelRun();
    this.token += 1;
  }

  private settle(token: number, reason: SettleReason): void {
    if (token !== this.token) {
      this.opts.onStale?.(token, this.token);
      return;
    }
    const run = this.active;
    this.cancelFrame();
    if (this.timerId !== null) {
      this.sched.clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.active = null;
    this.value = run?.to ?? this.value;
    this.opts.onSettle?.({
      token,
      target: run?.to ?? (this.value >= 0.5 ? 1 : 0),
      reason,
      elapsedMs: run ? this.sched.now() - run.start : 0,
    });
  }

  private cancelRun(): void {
    this.cancelFrame();
    if (this.timerId !== null) {
      this.sched.clearTimeout(this.timerId);
      this.timerId = null;
    }
    this.active = null;
  }

  private cancelFrame(): void {
    if (this.rafId !== null) {
      this.sched.cancelFrame(this.rafId);
      this.rafId = null;
    }
  }
}

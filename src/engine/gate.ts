/**
 * 与 React 无关的竞态安全原语。
 *
 * 解决的问题（对应需求 4）：
 * - 快速连点 / 中途反向时，旧一次操作的「动画完成通知」可能晚于新操作到达；
 * - 所有完成通知都携带「代际令牌」，到达时只认当前代际；
 * - 过期通知会被显式丢弃并通过 onStale 上报（状态记录里可见），
 *   绝不能再去收掉新展开的内容。
 *
 * 时钟 / 调度器可注入，便于 `scripts/selfcheck.ts` 用假时钟做确定性验证。
 */

import { easeOutCubic, type MotionProfile } from './timing';

export type TimerHandle = ReturnType<typeof setTimeout>;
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
  clearTimeout: (id) => clearTimeout(id),
  requestFrame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
};

export interface CompletionHandlers {
  /** 发起这次通知时的代际令牌 */
  token: number;
  /** 令牌仍为当前代际时才执行（真正的落点结算） */
  onSettle: (token: number) => void;
  /** 令牌已过期：通知被丢弃，仅用于记录，不允许改状态 */
  onStale?: (staleToken: number, currentToken: number) => void;
}

/**
 * 按「通道」管理代际。
 * - 视图切换 / 提示条：每个舞台一个通道（同一时刻只有一个当前目标）。
 * - 手风琴：每个条目一个通道（不同条目各自的动画互不作废）。
 */
export class GenerationGate {
  private tokens = new Map<string, number>();
  private pending = new Set<TimerHandle>();

  constructor(private readonly sched: Scheduler = browserScheduler) {}

  /** 开启某通道的新一代操作，返回新令牌；旧通知此后全部过期 */
  begin(channel: string): number {
    const next = (this.tokens.get(channel) ?? 0) + 1;
    this.tokens.set(channel, next);
    return next;
  }

  current(channel: string): number {
    return this.tokens.get(channel) ?? 0;
  }

  /**
   * 安排一次动画完成通知。注意：不会取消旧通知 —— 真实环境里旧定时器仍会触发，
   * 正是靠令牌校验把它们挡在状态写入之前；过期事件会走到 onStale。
   */
  notifyAfter(channel: string, ms: number, handlers: CompletionHandlers): TimerHandle {
    const id = this.sched.setTimeout(() => {
      this.pending.delete(id);
      if (handlers.token !== this.current(channel)) {
        handlers.onStale?.(handlers.token, this.current(channel));
        return;
      }
      handlers.onSettle(handlers.token);
    }, Math.max(0, ms));
    this.pending.add(id);
    return id;
  }

  /** 重置 / 卸载：作废旧代际并取消所有尚未触发的完成通知（含还没显示的后续流程） */
  invalidateAll(): void {
    for (const id of this.pending) this.sched.clearTimeout(id);
    this.pending.clear();
    for (const [channel, token] of this.tokens) this.tokens.set(channel, token + 1);
  }
}

export type SettleReason = 'complete' | 'instant' | 'mode-switch';

export interface TweenSettleInfo {
  token: number;
  target: 0 | 1;
  reason: SettleReason;
  elapsedMs: number;
}

export interface ValueTweenOptions {
  durationFor: (profile: MotionProfile) => number;
  onUpdate?: (easedValue: number) => void;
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
 * 0→1 数值补间（设置探针的位移等）。rAF 驱动，自带代际校验；
 * `applyProfile` 用于「动画进行到一半切换动效设置」：
 * 若新剖面时长为 0，立即把当前运行落到它自己的目标，并以 mode-switch 结算，
 * 保证当前操作有明确落点。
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

  runTo(target: 0 | 1, profile: MotionProfile): number {
    this.cancelRun();
    const token = ++this.token;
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
      const eased = easeOutCubic(t);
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

  /** 剖面变化时调用；返回是否因此产生了一次提前落点结算 */
  applyProfile(profile: MotionProfile): boolean {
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

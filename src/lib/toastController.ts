/**
 * 临时提示（Toast）的框架无关控制器。
 *
 * 保证（对应需求 2、5）：
 * - 两栏使用同一份文案预设与同一个阅读时长 `readMs`（5200ms，与剖面无关）；
 * - 同一时间只展示一条，其余排队；每条都给足阅读时间；
 * - 进场 / 退场时长由剖面决定（reduced 为 0），但阅读时长不被压缩；
 * - `reset()` 把「正在展示 + 退场中 + 尚未显示的排队」连同所有计时器一并清空，
 *   重置后旧计时器即使触发也因代际失效而无法推进队列；
 * - 退场完成回调带代际校验，过期回调不能推进 / 清空新的提示。
 */

import { browserScheduler, type Scheduler } from './gate';
import type { MotionProfile } from './timing';

export type ToastTone = 'info' | 'success' | 'warning';

export interface ToastMessage {
  id: number;
  title: string;
  body: string;
  tone: ToastTone;
}

export type ToastPhase = 'idle' | 'visible' | 'exiting';

export interface ToastViewSnapshot {
  /** 当前挂在 DOM 上的提示（退场期间仍是旧消息）。 */
  rendered: ToastMessage | null;
  /** 正在展示 / 阅读的消息（退场期间仍指它）。 */
  active: ToastMessage | null;
  /** 尚未显示的排队消息。 */
  waiting: ToastMessage[];
  phase: ToastPhase;
  /** 每次展示新消息递增，用作 React key 与进场动画重启键。 */
  showKey: number;
}

interface QueueModel {
  active: ToastMessage | null;
  waiting: ToastMessage[];
  nextId: number;
}

const INITIAL_QUEUE: QueueModel = { active: null, waiting: [], nextId: 1 };

export interface ToastTiming {
  readMs: number;
  exitMs: number;
}

export interface ToastControllerHooks {
  onShow?: (msg: ToastMessage, queueDepth: number) => void;
  onQueue?: (msg: ToastMessage, depth: number) => void;
  onAdvance?: (from: ToastMessage | null, to: ToastMessage | null) => void;
  onReset?: () => void;
  onStale?: (tag: string) => void;
}

export class ToastController {
  private queue: QueueModel = { ...INITIAL_QUEUE };
  private snapshot: ToastViewSnapshot = {
    rendered: null,
    active: null,
    waiting: [],
    phase: 'idle',
    showKey: 0,
  };

  private readTimer: ReturnType<Scheduler['setTimeout']> | null = null;
  private exitTimer: ReturnType<Scheduler['setTimeout']> | null = null;
  /** 每次展示周期 / 重置递增；定时器回调只认当前周期。 */
  private cycle = 0;
  private exitCycle = 0;
  private readonly readMs: number;
  private exitMs: number;

  private listeners = new Set<() => void>();

  constructor(
    private readonly sched: Scheduler = browserScheduler,
    timing: ToastTiming = { readMs: 5200, exitMs: 220 },
    private readonly hooks: ToastControllerHooks = {},
  ) {
    this.readMs = timing.readMs;
    this.exitMs = timing.exitMs;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): ToastViewSnapshot => this.snapshot;

  private emit(): void {
    this.listeners.forEach((fn) => fn());
  }

  /** 入队一条提示；没有正在展示的消息时立即成为当前条。 */
  enqueue(input: Omit<ToastMessage, 'id'>): ToastMessage {
    const message: ToastMessage = { ...input, id: this.queue.nextId };
    this.queue.nextId += 1;
    if (this.queue.active === null) {
      this.queue.active = message;
      this.present(message);
      this.hooks.onShow?.(message, this.queue.waiting.length);
    } else {
      this.queue.waiting = [...this.queue.waiting, message];
      this.publishWaiting();
      this.hooks.onQueue?.(message, this.queue.waiting.length);
    }
    return message;
  }

  /** 用户点关闭：播放退场后推进队列。 */
  closeActive(): void {
    if (!this.snapshot.rendered || this.snapshot.phase === 'exiting') return;
    this.beginExit('manual');
  }

  /** 剖面切换：若切到零时长且正在退场，立即完成退场落点。 */
  applyProfile(profile: MotionProfile): void {
    this.exitMs = profile === 'reduced' ? 0 : this.exitMs === 0 ? 220 : this.exitMs;
    if (profile === 'reduced' && this.snapshot.phase === 'exiting') {
      this.clearExitTimer();
      this.commitAdvance('mode-switch');
    }
  }

  /** 恢复初始：清空展示、退场、排队与所有计时器（需求 5）。 */
  reset(): void {
    this.clearReadTimer();
    this.clearExitTimer();
    this.cycle += 1;
    this.exitCycle += 1;
    this.queue = { ...INITIAL_QUEUE, nextId: this.queue.nextId };
    this.snapshot = {
      rendered: null,
      active: null,
      waiting: [],
      phase: 'idle',
      showKey: this.snapshot.showKey,
    };
    this.emit();
    this.hooks.onReset?.();
  }

  dispose(): void {
    this.clearReadTimer();
    this.clearExitTimer();
  }

  // ---- 内部流程 -----------------------------------------------------------

  private present(message: ToastMessage): void {
    this.clearReadTimer();
    const cycle = (this.cycle += 1);
    this.snapshot = {
      ...this.snapshot,
      rendered: message,
      active: message,
      waiting: [...this.queue.waiting],
      phase: 'visible',
      showKey: this.snapshot.showKey + 1,
    };
    this.emit();
    // 阅读时长与剖面无关（应用中两栏均为 5200ms）。
    this.readTimer = this.sched.setTimeout(() => {
      this.readTimer = null;
      if (cycle !== this.cycle) {
        this.hooks.onStale?.('read');
        return;
      }
      this.beginExit('read');
    }, this.readMs);
  }

  private beginExit(_reason: 'read' | 'manual'): void {
    if (this.snapshot.phase === 'exiting' || !this.snapshot.rendered) return;
    this.clearReadTimer();
    this.exitCycle += 1;
    const token = this.exitCycle;
    this.snapshot = { ...this.snapshot, phase: 'exiting' };
    this.emit();
    this.exitTimer = this.sched.setTimeout(() => {
      this.exitTimer = null;
      if (token !== this.exitCycle) {
        this.hooks.onStale?.('exit');
        return;
      }
      this.commitAdvance('complete');
    }, this.exitMs);
  }

  private commitAdvance(_reason: 'complete' | 'mode-switch'): void {
    const from = this.queue.active;
    const [next, ...rest] = this.queue.waiting;
    this.queue = { active: next ?? null, waiting: rest, nextId: this.queue.nextId };
    this.clearExitTimer();
    if (next) {
      this.present(next);
      this.hooks.onAdvance?.(from, next);
    } else {
      this.cycle += 1; // 让旧阅读计时器失效
      this.snapshot = {
        rendered: null,
        active: null,
        waiting: [],
        phase: 'idle',
        showKey: this.snapshot.showKey,
      };
      this.emit();
      this.hooks.onAdvance?.(from, null);
    }
  }

  private publishWaiting(): void {
    this.snapshot = { ...this.snapshot, waiting: [...this.queue.waiting] };
    this.emit();
  }

  private clearReadTimer(): void {
    if (this.readTimer !== null) {
      this.sched.clearTimeout(this.readTimer);
      this.readTimer = null;
    }
  }

  private clearExitTimer(): void {
    if (this.exitTimer !== null) {
      this.sched.clearTimeout(this.exitTimer);
      this.exitTimer = null;
    }
  }
}

/** 演示用提示文案：信息密度足以验证「减少动态并没有少给内容」。 */
export const TOAST_PRESETS: Array<Omit<ToastMessage, 'id'>> = [
  {
    tone: 'success',
    title: '保存成功',
    body: '对照结果已记录：左右两栏到达同一状态；减少动态下文案完整、阅读时间仍是 5.2 秒。',
  },
  {
    tone: 'info',
    title: '已同步到两边',
    body: '这次操作同时发给「普通动效」与「减少动态」两栏，各自的代际令牌独立校验。',
  },
  {
    tone: 'warning',
    title: '检测到快速连点',
    body: '状态按最后一次操作落定；过时的动画完成通知被丢弃，不会改写当前展开内容。',
  },
  {
    tone: 'info',
    title: '阅读时间未缩短',
    body: '减少动态只移除位移与过渡，这条提示仍停留 5.2 秒，足够读完正文再继续。',
  },
];

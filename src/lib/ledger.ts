import { useSyncExternalStore } from 'react';
import { formatClock, type ExampleId, type LogSide } from './timing';

/**
 * 全局状态记录（事件台账）。
 * 与 React 无关的外部 store：六个对照栏 + 设置探针 + 脚本运行器都往这里写，
 * 右侧「状态记录中心」订阅它渲染时间线。每条 settle 都带 ready 语义，
 * 可以直接看出「什么时候已经可以继续操作」。
 */

export type LogKind =
  | 'action' // 用户 / 脚本发起的操作
  | 'settle' // 一次过渡的落点结算（当前代际生效）
  | 'stale' // 过期的动画完成通知被丢弃
  | 'setting' // 动效设置 / 剖面变化
  | 'queue' // 提示队列变化
  | 'script' // 脚本步骤
  | 'reset' // 重置
  | 'system'; // 系统偏好等环境事件

export interface LogEvent {
  id: number;
  at: number;
  clock: string;
  example: ExampleId | 'probe' | 'global';
  side: LogSide;
  kind: LogKind;
  text: string;
  /** settle 事件为 true 时表示该通道已落到最终状态、可以继续操作。 */
  ready?: boolean;
  gen?: number;
}

export type NewLogEvent = Omit<LogEvent, 'id' | 'at' | 'clock'>;

const MAX_EVENTS = 220;

class LedgerStore {
  private snapshot: LogEvent[] = [];
  private listeners = new Set<() => void>();
  private nextId = 1;

  log(event: NewLogEvent): LogEvent {
    const full: LogEvent = {
      ...event,
      id: this.nextId++,
      at: Date.now(),
      clock: formatClock(Date.now()),
    };
    this.snapshot = [...this.snapshot, full].slice(-MAX_EVENTS);
    this.listeners.forEach((fn) => fn());
    return full;
  }

  clear(): void {
    this.snapshot = [];
    this.listeners.forEach((fn) => fn());
  }

  getEvents(): LogEvent[] {
    return this.snapshot;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): LogEvent[] => this.snapshot;
}

export const ledger = new LedgerStore();

export function useLedgerEvents(): LogEvent[] {
  return useSyncExternalStore(ledger.subscribe, ledger.getSnapshot);
}

export const KIND_META: Record<LogKind, { label: string; tone: string }> = {
  action: { label: '操作', tone: 'action' },
  settle: { label: '落点', tone: 'settle' },
  stale: { label: '过期丢弃', tone: 'stale' },
  setting: { label: '设置', tone: 'setting' },
  queue: { label: '队列', tone: 'queue' },
  script: { label: '脚本', tone: 'script' },
  reset: { label: '重置', tone: 'reset' },
  system: { label: '系统', tone: 'system' },
};

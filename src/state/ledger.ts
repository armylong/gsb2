/**
 * 全局状态记录（State Ledger）。
 * 所有舞台的意图、过渡开始、落点结算、过期通知丢弃、设置切换、重置、脚本步骤
 * 都追加到这里；面板据此回答「什么时候已经可以继续操作」。
 *
 * 用 useSyncExternalStore 暴露给 React，日志上限 500 条。
 */

import { useSyncExternalStore } from 'react';
import type { ExampleId, LogSide } from '../engine/timing';

export type LogKind =
  | 'intent' // 收到操作意图
  | 'start' // 过渡开始
  | 'settle' // 当前代际完成、落点确定（= 可继续操作）
  | 'stale' // 过时完成通知被丢弃
  | 'mode' // 动效设置 / 剖面切换
  | 'toast' // 提示入队 / 展示 / 关闭
  | 'reset' // 恢复初始状态
  | 'script' // 演示脚本步骤
  | 'system'; // 系统偏好等全局事件

export interface LogEntry {
  id: number;
  at: number;
  example: ExampleId | 'system';
  side: LogSide;
  kind: LogKind;
  text: string;
  /** 关联的代际令牌（如有） */
  token?: number;
  /** 本次过渡实际 / 配置耗时 ms */
  ms?: number;
  /** 该条是否标志着「现在可以继续操作」 */
  ready?: boolean;
}

const MAX_ENTRIES = 500;

class LedgerStore {
  private entries: LogEntry[] = [];
  private listeners = new Set<() => void>();
  private nextId = 1;

  push(entry: Omit<LogEntry, 'id' | 'at'>): LogEntry {
    const full: LogEntry = { ...entry, id: this.nextId++, at: Date.now() };
    this.entries = [...this.entries, full].slice(-MAX_ENTRIES);
    this.emit();
    return full;
  }

  clear(): void {
    this.entries = [];
    this.emit();
  }

  getSnapshot = (): LogEntry[] => this.entries;

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };

  private emit(): void {
    for (const cb of this.listeners) cb();
  }
}

export const ledger = new LedgerStore();

export function useLedgerEntries(): LogEntry[] {
  return useSyncExternalStore(ledger.subscribe, ledger.getSnapshot);
}

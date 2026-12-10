/** 主页面演练台 / 链路回放共享的运行时依赖 */
import type { Policy } from '../security/policy';
import type { SecurityLogStore } from '../shared/logger';
import type { DemoState } from './state';
import type { VectorMarker } from '../security/corpus';

export interface DemoRuntime {
  policy: Policy;
  log: SecurityLogStore;
  state: DemoState;
  /** 与生产 window message listener 相同的处理函数（合成事件走同一套代码） */
  handleMessageEvent: (e: MessageEvent) => void;
  /** 打开真实跨源攻击者弹窗（localhost:4179） */
  openAttacker: (auto?: boolean) => Window | null;
  toast: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

export function markerHit(m: VectorMarker): boolean {
  if (m.target === 'window') return Boolean((window as unknown as Record<string, unknown>)[m.name]);
  return Boolean((Object.prototype as unknown as Record<string, unknown>)[m.name]);
}

export function anyMarkerHit(markers?: VectorMarker[]): boolean {
  return (markers ?? []).some(markerHit);
}

export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

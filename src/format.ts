import type { EventAction, StepEvent } from './sim/types';

export const ACTION_LABELS: Partial<Record<EventAction, string>> = {
  moved: '前进',
  stopped: '停住',
  waiting: '入口等待',
  inserted: '进入入口格',
  departed: '离场',
};

export function eventTone(e: StepEvent): 'move' | 'stop' | 'queue' | 'insert' | 'exit' {
  if (e.action === 'moved') return 'move';
  if (e.action === 'departed' || e.action === 'inserted') return 'exit';
  if (e.action === 'waiting') return 'queue';
  if (e.action === 'stopped' && e.reasonCode === 'exit-closed') return 'stop';
  return 'stop';
}

export function modeLabel(mode: 'fixed' | 'alternate'): string {
  return mode === 'fixed' ? '固定优先（A 侧先过）' : '双方轮流';
}

export function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

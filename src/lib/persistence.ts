/**
 * 复核状态持久化（localStorage）。
 * 页面变窄、重开工单或刷新后，工单时刻 / 版本 / 所选敲键 / 复核标记仍可对应（要求 3）。
 * 按工单 id 分键，版本号前向兼容；解析失败一律回退默认值，不阻塞页面。
 */
import type { VersionKey } from './types';

export interface ReviewMark {
  strikeId: number;
  marked: boolean;
  note: string;
  updatedAt: string;
}

export interface PersistedState {
  workOrderId: string;
  version: VersionKey;
  jobTimeSec: number;
  selectedStrikeId: number | null;
  marks: Record<string, ReviewMark>;
}

const PREFIX = 'lrc-review:v1:';

function key(workOrderId: string): string {
  return `${PREFIX}${workOrderId}`;
}

export function loadState(workOrderId: string): PersistedState | null {
  try {
    const raw = localStorage.getItem(key(workOrderId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedState;
    if (typeof parsed.workOrderId !== 'string' || parsed.workOrderId !== workOrderId) return null;
    if (parsed.version !== 'pre' && parsed.version !== 'post') parsed.version = 'pre';
    if (typeof parsed.jobTimeSec !== 'number' || !Number.isFinite(parsed.jobTimeSec)) parsed.jobTimeSec = 0;
    if (!parsed.marks || typeof parsed.marks !== 'object') parsed.marks = {};
    return parsed;
  } catch {
    return null;
  }
}

export function saveState(state: PersistedState): void {
  try {
    localStorage.setItem(key(state.workOrderId), JSON.stringify(state));
  } catch {
    /* 隐私模式 / 配额满：静默降级，不影响试听 */
  }
}

export function clearState(workOrderId: string): void {
  try {
    localStorage.removeItem(key(workOrderId));
  } catch {
    /* ignore */
  }
}

import type { PersistedState } from './types';
import { createInitialState, STORAGE_KEY } from './seed';
import { GRIDS } from './geometry';

/** 粗略结构校验, 防止 localStorage 里的旧数据/脏数据崩页面 */
function isValid(value: unknown): value is PersistedState {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.version !== 1 || typeof v.currentGridId !== 'string') return false;
  if (typeof v.boxes !== 'object' || v.boxes === null) return false;
  const gridIds = new Set(GRIDS.map((g) => g.id));
  if (!gridIds.has(v.currentGridId)) return false;
  const boxes = v.boxes as Record<string, unknown>;
  return Object.keys(boxes).every((id) => gridIds.has(id));
}

export function loadState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialState();
    const parsed: unknown = JSON.parse(raw);
    if (!isValid(parsed)) return createInitialState();
    // 新增盒型时补齐缺失的盒状态
    const base = createInitialState();
    for (const grid of GRIDS) {
      if (!parsed.boxes[grid.id]) parsed.boxes[grid.id] = base.boxes[grid.id];
    }
    return parsed;
  } catch {
    return createInitialState();
  }
}

export function saveState(state: PersistedState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 隐私模式等场景下静默失败, 不影响页面使用
  }
}

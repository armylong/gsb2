import { clampSpan, FULL_CIRCLE, norm, type Arc } from './geometry';
import type { AppState, Plan } from './types';
import { makeInitialState } from './presets';

const STORAGE_KEY = 'azimuth-occlusion-demo:v1';

function sanitizeArc(value: unknown): Arc | null {
  if (!value || typeof value !== 'object') return null;
  const a = value as Record<string, unknown>;
  const start = Number(a.start);
  const span = Number(a.span);
  if (!Number.isFinite(start) || !Number.isFinite(span)) return null;
  const safeSpan = clampSpan(span);
  return { start: norm(start), span: Math.min(FULL_CIRCLE, safeSpan) };
}

function sanitizePlan(value: unknown): Plan | null {
  if (!value || typeof value !== 'object') return null;
  const p = value as Record<string, unknown>;
  if (typeof p.id !== 'string' || typeof p.name !== 'string') return null;
  const candidates = Array.isArray(p.candidates)
    ? p.candidates.map(sanitizeArc).filter((a): a is Arc => a !== null)
    : [];
  const occlusions = Array.isArray(p.occlusions)
    ? p.occlusions.map(sanitizeArc).filter((a): a is Arc => a !== null)
    : [];
  if (candidates.length === 0) return null;
  return {
    id: p.id,
    name: p.name,
    candidates,
    occlusions,
    snapEnabled: p.snapEnabled !== false,
    selectedLayer: p.selectedLayer === 'occlusion' ? 'occlusion' : 'candidate',
    selectedArcIndex: 0,
    selectedHandle: p.selectedHandle === 'end' ? 'end' : 'start',
    highlight: null,
  };
}

/** 刷新后还原最后的区间与吸附设置；数据损坏时回退到初始状态 */
export function loadState(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return makeInitialState();
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!Array.isArray(parsed.plans)) return makeInitialState();
    const plans = parsed.plans.map(sanitizePlan).filter((p): p is Plan => p !== null);
    if (plans.length === 0) return makeInitialState();
    const activePlanId =
      typeof parsed.activePlanId === 'string' && plans.some((p) => p.id === parsed.activePlanId)
        ? (parsed.activePlanId as string)
        : plans[0].id;
    return { version: 1, plans, activePlanId };
  } catch {
    return makeInitialState();
  }
}

export function saveState(state: AppState): void {
  try {
    const persistable = {
      version: 1,
      activePlanId: state.activePlanId,
      plans: state.plans.map(({ highlight: _highlight, ...rest }) => {
        void _highlight;
        return rest;
      }),
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(persistable));
  } catch {
    // 隐私模式或存储被禁用时静默降级，不影响演示
  }
}

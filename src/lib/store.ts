import { useEffect, useMemo, useReducer } from 'react';
import type { AppState, HandleKind, LayerKind, Plan } from './types';
import { loadState, saveState } from './storage';
import { makePlan, OCCLUSION_PRESETS } from './presets';
import { uid } from './id';
import {
  FULL_CIRCLE,
  intersectArcs,
  makeArc,
  shiftArc,
  subtractOcclusions,
  withMovedEnd,
  withMovedStart,
  type Arc,
} from './geometry';

type Action =
  | { type: 'MOVE_HANDLE'; planId: string; layer: LayerKind; index: number; handle: HandleKind; angle: number }
  | { type: 'SHIFT_ARC'; planId: string; layer: LayerKind; index: number; delta: number }
  | { type: 'SET_ARC'; planId: string; layer: LayerKind; index: number; start: number; span: number }
  | { type: 'ADD_ARC'; planId: string; layer: LayerKind; arc: Arc }
  | { type: 'REMOVE_ARC'; planId: string; layer: LayerKind; index: number }
  | { type: 'SELECT'; planId: string; layer: LayerKind; index: number; handle: HandleKind }
  | { type: 'SET_SNAP'; planId: string; enabled: boolean }
  | { type: 'SET_HIGHLIGHT'; planId: string; arc: Arc | null }
  | { type: 'APPLY_PRESET'; planId: string; presetId: string }
  | { type: 'DUPLICATE_PLAN'; planId: string }
  | { type: 'ADD_PLAN' }
  | { type: 'REMOVE_PLAN'; planId: string }
  | { type: 'RENAME_PLAN'; planId: string; name: string }
  | { type: 'SET_ACTIVE'; planId: string };

function updatePlan(state: AppState, planId: string, fn: (p: Plan) => Plan): AppState {
  return {
    ...state,
    plans: state.plans.map((p) => (p.id === planId ? fn(p) : p)),
  };
}

function updateLayerArc(p: Plan, layer: LayerKind, index: number, fn: (arc: Arc) => Arc): Plan {
  const list = layer === 'candidate' ? p.candidates : p.occlusions;
  const next = list.map((arc, i) => (i === index ? fn(arc) : arc));
  const base =
    layer === 'candidate' ? { ...p, candidates: next } : { ...p, occlusions: next };
  // 几何发生变化，旧的列表高亮可能已失效，清掉避免错位
  return { ...base, highlight: null };
}

function sanitizeIndex(list: Arc[], index: number): number {
  return Math.max(0, Math.min(index, list.length - 1));
}

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'MOVE_HANDLE': {
      return updatePlan(state, action.planId, (p) =>
        updateLayerArc(p, action.layer, action.index, (arc) =>
          action.handle === 'start'
            ? withMovedStart(arc, action.angle)
            : withMovedEnd(arc, action.angle),
        ),
      );
    }
    case 'SHIFT_ARC': {
      return updatePlan(state, action.planId, (p) =>
        updateLayerArc(p, action.layer, action.index, (arc) => shiftArc(arc, action.delta)),
      );
    }
    case 'SET_ARC': {
      return updatePlan(state, action.planId, (p) =>
        updateLayerArc(p, action.layer, action.index, () =>
          makeArc(action.start, action.span),
        ),
      );
    }
    case 'ADD_ARC': {
      return updatePlan(state, action.planId, (p) => {
        const list = action.layer === 'candidate' ? p.candidates : p.occlusions;
        const added = [...list, action.arc];
        const base =
          action.layer === 'candidate' ? { ...p, candidates: added } : { ...p, occlusions: added };
        return {
          ...base,
          selectedLayer: action.layer,
          selectedArcIndex: added.length - 1,
          selectedHandle: 'start',
          highlight: null,
        };
      });
    }
    case 'REMOVE_ARC': {
      return updatePlan(state, action.planId, (p) => {
        if (action.layer === 'candidate' && p.candidates.length <= 1) return p;
        const list = action.layer === 'candidate' ? p.candidates : p.occlusions;
        const next = list.filter((_, i) => i !== action.index);
        const base =
          action.layer === 'candidate' ? { ...p, candidates: next } : { ...p, occlusions: next };
        const newIndex = sanitizeIndex(
          action.layer === 'candidate' ? base.candidates : base.occlusions,
          Math.min(action.index, next.length - 1),
        );
        return { ...base, selectedArcIndex: newIndex };
      });
    }
    case 'SELECT': {
      return updatePlan(state, action.planId, (p) => ({
        ...p,
        selectedLayer: action.layer,
        selectedArcIndex: sanitizeIndex(
          action.layer === 'candidate' ? p.candidates : p.occlusions,
          action.index,
        ),
        selectedHandle: action.handle,
      }));
    }
    case 'SET_SNAP':
      return updatePlan(state, action.planId, (p) => ({ ...p, snapEnabled: action.enabled }));
    case 'SET_HIGHLIGHT':
      return updatePlan(state, action.planId, (p) => ({ ...p, highlight: action.arc }));
    case 'APPLY_PRESET': {
      const preset = OCCLUSION_PRESETS.find((x) => x.id === action.presetId);
      if (!preset) return state;
      return updatePlan(state, action.planId, (p) => ({
        ...p,
        candidates: preset.candidates.map((a) => makeArc(a.start, a.span)),
        occlusions: preset.occlusions.map((a) => makeArc(a.start, a.span)),
        selectedArcIndex: 0,
        selectedHandle: 'start',
        highlight: null,
      }));
    }
    case 'DUPLICATE_PLAN': {
      const src = state.plans.find((p) => p.id === action.planId);
      if (!src) return state;
      const copy: Plan = {
        ...src,
        id: uid('plan'),
        name: `${src.name} 副本`,
        candidates: src.candidates.map((a) => ({ ...a })),
        occlusions: src.occlusions.map((a) => ({ ...a })),
        highlight: null,
      };
      const idx = state.plans.findIndex((p) => p.id === action.planId);
      const plans = [...state.plans];
      plans.splice(idx + 1, 0, copy);
      return { ...state, plans, activePlanId: copy.id };
    }
    case 'ADD_PLAN': {
      const plan = makePlan({ name: `方案 ${state.plans.length + 1}` });
      return { ...state, plans: [...state.plans, plan], activePlanId: plan.id };
    }
    case 'REMOVE_PLAN': {
      if (state.plans.length <= 1) return state;
      const plans = state.plans.filter((p) => p.id !== action.planId);
      const activePlanId =
        state.activePlanId === action.planId ? plans[0].id : state.activePlanId;
      return { ...state, plans, activePlanId };
    }
    case 'RENAME_PLAN':
      return updatePlan(state, action.planId, (p) => ({ ...p, name: action.name }));
    case 'SET_ACTIVE':
      return { ...state, activePlanId: action.planId };
    default:
      return state;
  }
}

export interface PlanDerived {
  /** 每个候选窗口经过遮挡后剩余的可见段 */
  perWindowVisible: Arc[][];
  /** 全部窗口并集在扣除遮挡后的可见段（列表用） */
  visibleUnion: Arc[];
  /** 两个（及以上）窗口同时都露出的共同天空 */
  sharedVisible: Arc[];
  /** 候选窗口总跨度与可见总跨度 */
  candidateTotal: number;
  visibleTotal: number;
  sharedTotal: number;
  fullCovered: boolean;
}

export function derivePlan(plan: Plan): PlanDerived {
  const perWindowVisible = plan.candidates.map((w) => subtractOcclusions([w], plan.occlusions));
  const visibleUnion = subtractOcclusions(plan.candidates, plan.occlusions);
  const sharedVisible =
    perWindowVisible.length > 1
      ? perWindowVisible.slice(1).reduce((acc, segs) => intersectArcs(acc, segs), perWindowVisible[0])
      : perWindowVisible[0] ?? [];
  const sum = (arcs: Arc[]) => arcs.reduce((s, a) => s + a.span, 0);
  const candidateTotal = Math.min(FULL_CIRCLE, sum(plan.candidates));
  const visibleTotal = sum(visibleUnion);
  const sharedTotal = sum(sharedVisible);
  const fullCovered = plan.occlusions.some((o) => o.span >= FULL_CIRCLE - 0.05);
  return {
    perWindowVisible,
    visibleUnion,
    sharedVisible,
    candidateTotal,
    visibleTotal,
    sharedTotal,
    fullCovered,
  };
}

export function useAppStore() {
  const [state, dispatch] = useReducer(reducer, undefined, loadState);

  useEffect(() => {
    saveState(state);
  }, [state]);

  const actions = useMemo(
    () => ({
      moveHandle: (planId: string, layer: LayerKind, index: number, handle: HandleKind, angle: number) =>
        dispatch({ type: 'MOVE_HANDLE', planId, layer, index, handle, angle }),
      shiftArc: (planId: string, layer: LayerKind, index: number, delta: number) =>
        dispatch({ type: 'SHIFT_ARC', planId, layer, index, delta }),
      setArc: (planId: string, layer: LayerKind, index: number, start: number, span: number) =>
        dispatch({ type: 'SET_ARC', planId, layer, index, start, span }),
      addArc: (planId: string, layer: LayerKind, arc: Arc) =>
        dispatch({ type: 'ADD_ARC', planId, layer, arc }),
      removeArc: (planId: string, layer: LayerKind, index: number) =>
        dispatch({ type: 'REMOVE_ARC', planId, layer, index }),
      select: (planId: string, layer: LayerKind, index: number, handle: HandleKind) =>
        dispatch({ type: 'SELECT', planId, layer, index, handle }),
      setSnap: (planId: string, enabled: boolean) => dispatch({ type: 'SET_SNAP', planId, enabled }),
      setHighlight: (planId: string, arc: Arc | null) =>
        dispatch({ type: 'SET_HIGHLIGHT', planId, arc }),
      applyPreset: (planId: string, presetId: string) =>
        dispatch({ type: 'APPLY_PRESET', planId, presetId }),
      duplicatePlan: (planId: string) => dispatch({ type: 'DUPLICATE_PLAN', planId }),
      addPlan: () => dispatch({ type: 'ADD_PLAN' }),
      removePlan: (planId: string) => dispatch({ type: 'REMOVE_PLAN', planId }),
      renamePlan: (planId: string, name: string) =>
        dispatch({ type: 'RENAME_PLAN', planId, name }),
      setActive: (planId: string) => dispatch({ type: 'SET_ACTIVE', planId }),
    }),
    [],
  );

  const activePlan = useMemo(
    () => state.plans.find((p) => p.id === state.activePlanId) ?? state.plans[0],
    [state],
  );

  return { state, actions, activePlan };
}

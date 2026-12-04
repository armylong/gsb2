import { useMemo, useReducer } from 'react';
import {
  allGaps,
  BlockedZone,
  buildCutList,
  gapCapacity,
  Placement,
  placedByType,
  sanitizePlacements,
  SegmentType,
  SnapCandidate,
  Strip,
  uid,
} from './geometry';
import { autoPlan, FragmentationDemo, UnfilledItem } from './solver';

export interface PlannerState {
  strips: Strip[];
  types: SegmentType[];
  placements: Placement[];
  kerf: number;
  past: Snapshot[];
  lastAutoReport: {
    unfilled: UnfilledItem[];
    demos: FragmentationDemo[];
    added: number;
  } | null;
}

interface Snapshot {
  strips: Strip[];
  types: SegmentType[];
  placements: Placement[];
  kerf: number;
}

function snapshot(s: PlannerState): Snapshot {
  return {
    strips: structuredClone(s.strips),
    types: structuredClone(s.types),
    placements: structuredClone(s.placements),
    kerf: s.kerf,
  };
}

export type PlannerAction =
  | { type: 'addStrip' }
  | { type: 'removeStrip'; stripId: string }
  | { type: 'setStripLength'; stripId: string; length: number }
  | { type: 'renameStrip'; stripId: string; name: string }
  | { type: 'addBlocked'; stripId: string; start: number; end: number }
  | { type: 'removeBlocked'; stripId: string; zoneId: string }
  | { type: 'setType'; index: number; patch: Partial<SegmentType> }
  | { type: 'setKerf'; kerf: number }
  | { type: 'place'; candidate: SnapCandidate }
  | { type: 'removePlacement'; id: string }
  | { type: 'togglePin'; id: string }
  | { type: 'autoPlan' }
  | { type: 'undo' }
  | { type: 'loadDemo'; demo: 'default' | 'fragment' }
  | { type: 'resetAll' };

const TYPE_COLORS = ['#c77d4f', '#6d8f5f', '#5f7ea6', '#a66a8f'];

function initialState(): PlannerState {
  const types: SegmentType[] = [
    { id: 't1', name: '甲段', length: 25, qty: 2 },
    { id: 't2', name: '乙段', length: 18, qty: 2 },
    { id: 't3', name: '丙段', length: 12, qty: 2 },
    { id: 't4', name: '丁段', length: 20, qty: 1 },
  ];
  const strips: Strip[] = [
    {
      id: 's1',
      name: '纸条①',
      length: 100,
      blocked: [{ id: 'b1', start: 42, end: 52 }],
    },
    {
      id: 's2',
      name: '纸条②',
      length: 60,
      blocked: [{ id: 'b2', start: 25, end: 35 }],
    },
  ];
  return {
    strips,
    types,
    placements: [],
    kerf: 1,
    past: [],
    lastAutoReport: null,
  };
}

/**
 * 凑不齐演示：
 * 纸条③ 两个空档各 25（总 50），甲段净长 26 —— 总量够放一根，
 * 但两个空档都只差 1，没有任何单独空档放得下。
 */
function fragmentDemoState(): PlannerState {
  const base = initialState();
  return {
    ...base,
    strips: [
      ...base.strips,
      {
        id: 's3',
        name: '纸条③',
        length: 60,
        blocked: [{ id: 'b3', start: 25, end: 35 }],
      },
    ],
    types: [
      { id: 't1', name: '甲段', length: 26, qty: 5 },
      { id: 't2', name: '乙段', length: 12, qty: 2 },
      { id: 't3', name: '丙段', length: 10, qty: 2 },
      { id: 't4', name: '丁段', length: 20, qty: 1 },
    ],
  };
}

function withPast(s: PlannerState, mutate: (draft: PlannerState) => void): PlannerState {
  const past = [...s.past, snapshot(s)].slice(-30);
  const next: PlannerState = {
    ...s,
    strips: structuredClone(s.strips),
    types: structuredClone(s.types),
    placements: structuredClone(s.placements),
    past,
    lastAutoReport: null,
  };
  mutate(next);
  return next;
}

function reducer(state: PlannerState, action: PlannerAction): PlannerState {
  switch (action.type) {
    case 'addStrip':
      return withPast(state, (d) => {
        const n = d.strips.length + 1;
        d.strips.push({ id: uid('s'), name: `纸条${'①②③④⑤⑥⑦⑧⑨'[n - 1] ?? n}`, length: 80, blocked: [] });
      });

    case 'removeStrip':
      return withPast(state, (d) => {
        d.strips = d.strips.filter((s) => s.id !== action.stripId);
        d.placements = d.placements.filter((p) => p.stripId !== action.stripId);
      });

    case 'setStripLength':
      return withPast(state, (d) => {
        const strip = d.strips.find((s) => s.id === action.stripId);
        if (!strip) return;
        strip.length = Math.max(1, action.length);
        strip.blocked = strip.blocked
          .filter((z) => z.start < strip.length)
          .map((z) => ({ ...z, end: Math.min(z.end, strip.length) }))
          .filter((z) => z.end > z.start);
        d.placements = sanitizePlacements(d.strips, d.placements);
      });

    case 'renameStrip':
      return withPast(state, (d) => {
        const strip = d.strips.find((s) => s.id === action.stripId);
        if (strip) strip.name = action.name;
      });

    case 'addBlocked':
      return withPast(state, (d) => {
        const strip = d.strips.find((s) => s.id === action.stripId);
        if (!strip || action.end <= action.start) return;
        const zone: BlockedZone = { id: uid('b'), start: action.start, end: action.end };
        strip.blocked = [...strip.blocked, zone].sort((a, b) => a.start - b.start);
        d.placements = sanitizePlacements(d.strips, d.placements);
      });

    case 'removeBlocked':
      return withPast(state, (d) => {
        const strip = d.strips.find((s) => s.id === action.stripId);
        if (!strip) return;
        strip.blocked = strip.blocked.filter((z) => z.id !== action.zoneId);
      });

    case 'setType':
      return withPast(state, (d) => {
        const t = d.types[action.index];
        if (!t) return;
        Object.assign(t, action.patch);
        if (action.patch.length !== undefined) {
          t.length = Math.max(0, action.patch.length);
          // 段长变化后，已有摆放保留长度快照，但剔除放不下的
          d.placements = sanitizePlacements(d.strips, d.placements);
        }
      });

    case 'setKerf':
      return withPast(state, (d) => {
        d.kerf = Math.max(0, action.kerf);
      });

    case 'place':
      return withPast(state, (d) => {
        const c = action.candidate;
        d.placements.push({
          id: uid('pl'),
          stripId: c.stripId,
          typeId: c.typeId,
          start: c.start,
          length: c.length,
          pinned: false,
        });
      });

    case 'removePlacement':
      return withPast(state, (d) => {
        d.placements = d.placements.filter((p) => p.id !== action.id);
      });

    case 'togglePin':
      return withPast(state, (d) => {
        const p = d.placements.find((x) => x.id === action.id);
        if (p) p.pinned = !p.pinned;
      });

    case 'autoPlan': {
      const result = autoPlan(state.strips, state.types, state.placements, state.kerf);
      return {
        ...state,
        placements: [...state.placements, ...result.additions],
        past: [...state.past, snapshot(state)].slice(-30),
        lastAutoReport: {
          unfilled: result.unfilled,
          demos: result.demos,
          added: result.additions.length,
        },
      };
    }

    case 'undo': {
      const prev = state.past[state.past.length - 1];
      if (!prev) return state;
      return {
        ...state,
        strips: prev.strips,
        types: prev.types,
        placements: prev.placements,
        kerf: prev.kerf,
        past: state.past.slice(0, -1),
        lastAutoReport: null,
      };
    }

    case 'resetAll':
      return initialState();

    case 'loadDemo':
      return action.demo === 'fragment' ? fragmentDemoState() : initialState();

    default:
      return state;
  }
}

export function usePlanner() {
  const [state, dispatch] = useReducer(reducer, undefined, initialState);

  const derived = useMemo(() => {
    const counts = placedByType(state.placements);
    const gaps = allGaps(state.strips, state.placements);
    const cutLists = state.strips.map((s) => ({
      strip: s,
      cuts: buildCutList(s, state.placements, state.kerf),
    }));
    const gapReport = state.strips.map((s) => {
      const sg = gaps.filter((g) => g.stripId === s.id);
      return {
        strip: s,
        gaps: sg.map((g) => ({ gap: g, capacity: gapCapacity(g, state.kerf) })),
      };
    });
    return { counts, gaps, cutLists, gapReport };
  }, [state.strips, state.types, state.placements, state.kerf]);

  return { state, dispatch, derived, typeColors: TYPE_COLORS };
}

import type {
  Boundary,
  Entry,
  Exit,
  Formation,
  Pass,
  Routine,
  Segment,
  Vec,
  Waypoint,
} from '../types';

export interface HistoryState {
  past: Routine[];
  present: Routine;
  future: Routine[];
}

export type EditAction =
  | { type: 'push'; updater: (r: Routine) => Routine }
  | { type: 'replace'; updater: (r: Routine) => Routine }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'reset'; routine: Routine };

const MAX_HISTORY = 100;

export function initHistory(routine: Routine): HistoryState {
  return { past: [], present: routine, future: [] };
}

export function historyReducer(state: HistoryState, action: EditAction): HistoryState {
  switch (action.type) {
    case 'push': {
      const next = action.updater(state.present);
      if (next === state.present) return state;
      return {
        past: [...state.past.slice(-(MAX_HISTORY - 1)), state.present],
        present: next,
        future: [],
      };
    }
    case 'replace': {
      // 拖拽过程中只替换当前版本,不新增历史;撤回时仍回到拖拽开始前的整份快照
      const next = action.updater(state.present);
      if (next === state.present) return state;
      return { ...state, present: next };
    }
    case 'undo': {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      return {
        past: state.past.slice(0, -1),
        present: previous,
        future: [state.present, ...state.future],
      };
    }
    case 'redo': {
      if (state.future.length === 0) return state;
      const [next, ...rest] = state.future;
      return {
        past: [...state.past, state.present],
        present: next,
        future: rest,
      };
    }
    case 'reset':
      return initHistory(action.routine);
    default:
      return state;
  }
}

// ---------- 不可变更新助手 ----------

function mapFormations(r: Routine, id: string, fn: (f: Formation) => Formation): Routine {
  return { ...r, formations: r.formations.map((f) => (f.id === id ? fn(f) : f)) };
}

function mapSegments(r: Routine, id: string, fn: (s: Segment) => Segment): Routine {
  return { ...r, segments: r.segments.map((s) => (s.id === id ? fn(s) : s)) };
}

function mapPasses(r: Routine, id: string, fn: (p: Pass) => Pass): Routine {
  return { ...r, passes: r.passes.map((p) => (p.id === id ? fn(p) : p)) };
}

export function setFormationPosition(r: Routine, formationId: string, dancerId: string, pos: Vec | null): Routine {
  return mapFormations(r, formationId, (f) => {
    const positions = { ...f.positions };
    if (pos === null) {
      delete positions[dancerId];
    } else {
      positions[dancerId] = pos;
    }
    return { ...f, positions };
  });
}

export function addWaypoint(r: Routine, segmentId: string, waypoint: Waypoint): Routine {
  return mapSegments(r, segmentId, (s) => ({ ...s, waypoints: [...s.waypoints, waypoint] }));
}

export function updateWaypoint(r: Routine, segmentId: string, waypointId: string, pos: Vec): Routine {
  return mapSegments(r, segmentId, (s) => ({
    ...s,
    waypoints: s.waypoints.map((w) => (w.id === waypointId ? { ...w, pos } : w)),
  }));
}

export function removeWaypoint(r: Routine, segmentId: string, waypointId: string): Routine {
  return mapSegments(r, segmentId, (s) => ({
    ...s,
    waypoints: s.waypoints.filter((w) => w.id !== waypointId),
  }));
}

export function setOverridePosition(
  r: Routine,
  passId: string,
  formationId: string,
  dancerId: string,
  pos: Vec,
): Routine {
  return mapPasses(r, passId, (p) => {
    const exists = p.overrides.some((o) => o.formationId === formationId);
    const overrides = exists
      ? p.overrides.map((o) =>
          o.formationId === formationId
            ? { ...o, positions: { ...o.positions, [dancerId]: pos } }
            : o,
        )
      : [...p.overrides, { formationId, positions: { [dancerId]: pos } }];
    return { ...p, overrides };
  });
}

export function clearOverridePosition(r: Routine, passId: string, formationId: string, dancerId: string): Routine {
  return mapPasses(r, passId, (p) => ({
    ...p,
    overrides: p.overrides.map((o) => {
      if (o.formationId !== formationId) return o;
      const positions = { ...o.positions };
      delete positions[dancerId];
      return { ...o, positions };
    }),
  }));
}

export function setSwap(r: Routine, passId: string, formationId: string, pair: [string, string] | null): Routine {
  return mapPasses(r, passId, (p) => {
    const others = p.overrides.filter((o) => o.formationId !== formationId);
    const current = p.overrides.find((o) => o.formationId === formationId);
    if (!pair) {
      if (!current) return p;
      return { ...p, overrides: [...others, { formationId, positions: current.positions }] };
    }
    return {
      ...p,
      overrides: [...others, { formationId, positions: current?.positions ?? {}, swap: pair }],
    };
  });
}

function upsertExit(p: Pass, exit: Exit): Pass {
  const rest = p.exits.filter((e) => !(e.segmentId === exit.segmentId && e.dancerId === exit.dancerId));
  return { ...p, exits: [...rest, exit] };
}

function upsertEntry(p: Pass, entry: Entry): Pass {
  const rest = p.entries.filter((e) => !(e.segmentId === entry.segmentId && e.dancerId === entry.dancerId));
  return { ...p, entries: [...rest, entry] };
}

export function setExit(r: Routine, passId: string, exit: Exit): Routine {
  return mapPasses(r, passId, (p) => upsertExit(p, exit));
}

export function removeExit(r: Routine, passId: string, segmentId: string, dancerId: string): Routine {
  return mapPasses(r, passId, (p) => ({
    ...p,
    exits: p.exits.filter((e) => !(e.segmentId === segmentId && e.dancerId === dancerId)),
  }));
}

export function setEntry(r: Routine, passId: string, entry: Entry): Routine {
  return mapPasses(r, passId, (p) => upsertEntry(p, entry));
}

export function removeEntry(r: Routine, passId: string, segmentId: string, dancerId: string): Routine {
  return mapPasses(r, passId, (p) => ({
    ...p,
    entries: p.entries.filter((e) => !(e.segmentId === segmentId && e.dancerId === dancerId)),
  }));
}

export function addBoundary(r: Routine, boundary: Boundary): Routine {
  return { ...r, boundaries: [...r.boundaries, boundary] };
}

export function setThreshold(r: Routine, threshold: number): Routine {
  return { ...r, collisionThreshold: threshold };
}

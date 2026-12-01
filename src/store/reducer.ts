import type { ChronicleEvent, ChronicleState, Dating, Relation, Source } from '../core/types';
import { SEED_STATE } from '../core/seed';

const STORAGE_KEY = 'oral-chronicle:v1';
const HISTORY_LIMIT = 50;

export interface UndoEntry {
  label: string;
  state: ChronicleState;
}

export interface StoreShape {
  state: ChronicleState;
  past: UndoEntry[];
}

export type Action =
  | { type: 'addEvent'; event: ChronicleEvent }
  | { type: 'updateEvent'; eventId: string; patch: Partial<ChronicleEvent>; dating?: Dating }
  | { type: 'deleteEvent'; eventId: string }
  | { type: 'toggleConfirm'; eventId: string }
  | { type: 'toggleSelect'; eventId: string }
  | { type: 'addRelation'; relation: Relation }
  | { type: 'deleteRelation'; relationId: string }
  | { type: 'saveSource'; source: Source; acceptedEventIds: string[] }
  | { type: 'addSource'; source: Source }
  | { type: 'deleteSource'; sourceId: string }
  | { type: 'replaceAll'; state: ChronicleState; label?: string }
  | { type: 'resetDemo' }
  | { type: 'undo' };

function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}
export const newId = uid;

function pushHistory(past: UndoEntry[], label: string, state: ChronicleState): UndoEntry[] {
  return [...past, { label, state }].slice(-HISTORY_LIMIT);
}

function removeEventRefs(state: ChronicleState, eventId: string): ChronicleState {
  return {
    ...state,
    events: state.events.filter((e) => e.id !== eventId),
    relations: state.relations.filter((r) => r.before !== eventId && r.after !== eventId),
    selectedIds: state.selectedIds.filter((id) => id !== eventId),
    sources: state.sources.map((s) => ({
      ...s,
      citations: s.citations.filter((c) => c.eventId !== eventId),
    })),
  };
}

export function reducer(shape: StoreShape, action: Action): StoreShape {
  const { state, past } = shape;

  switch (action.type) {
    case 'addEvent':
      return {
        past: pushHistory(past, `新增事件「${action.event.title}」`, state),
        state: { ...state, events: [...state.events, action.event] },
      };

    case 'updateEvent': {
      const events = state.events.map((e) => {
        if (e.id !== action.eventId) return e;
        return { ...e, ...action.patch, ...(action.dating ? { dating: action.dating } : {}) };
      });
      return {
        past: pushHistory(past, '编辑事件', state),
        state: { ...state, events },
      };
    }

    case 'deleteEvent':
      return {
        past: pushHistory(past, '删除事件', state),
        state: removeEventRefs(state, action.eventId),
      };

    case 'toggleConfirm':
      return {
        past: pushHistory(past, '切换手工确认', state),
        state: {
          ...state,
          events: state.events.map((e) =>
            e.id === action.eventId ? { ...e, confirmed: !e.confirmed } : e
          ),
        },
      };

    case 'toggleSelect': {
      const selectedIds = state.selectedIds.includes(action.eventId)
        ? state.selectedIds.filter((id) => id !== action.eventId)
        : [...state.selectedIds, action.eventId];
      // 选择状态不进撤销栈
      return { past, state: { ...state, selectedIds } };
    }

    case 'addRelation':
      return {
        past: pushHistory(past, '新增先后关系', state),
        state: { ...state, relations: [...state.relations, action.relation] },
      };

    case 'deleteRelation':
      return {
        past: pushHistory(past, '删除关系', state),
        state: { ...state, relations: state.relations.filter((r) => r.id !== action.relationId) },
      };

    case 'saveSource': {
      const sources = state.sources.some((s) => s.id === action.source.id)
        ? state.sources.map((s) => (s.id === action.source.id ? structuredClone(action.source) : s))
        : [...state.sources, structuredClone(action.source)];
      const accepted = new Set(action.acceptedEventIds);
      const events = state.events.map((e) => {
        const citation = action.source.citations.find((c) => c.eventId === e.id);
        if (citation?.dating && accepted.has(e.id) && !e.confirmed) {
          const sourceIds = e.sourceIds.includes(action.source.id)
            ? e.sourceIds
            : [...e.sourceIds, action.source.id];
          return { ...e, dating: structuredClone(citation.dating), sourceIds };
        }
        return e;
      });
      return {
        past: pushHistory(past, `保存资料「${action.source.title}」`, state),
        state: { ...state, sources, events },
      };
    }

    case 'addSource':
      return {
        past: pushHistory(past, `新增资料「${action.source.title}」`, state),
        state: { ...state, sources: [...state.sources, action.source] },
      };

    case 'deleteSource':
      return {
        past: pushHistory(past, '删除资料', state),
        state: {
          ...state,
          sources: state.sources.filter((s) => s.id !== action.sourceId),
          relations: state.relations.filter((r) => r.sourceId !== action.sourceId),
        },
      };

    case 'replaceAll':
      return {
        past: pushHistory(past, action.label ?? '导入年表', state),
        state: action.state,
      };

    case 'resetDemo':
      return {
        past: pushHistory(past, '重置为演示资料', state),
        state: structuredClone(SEED_STATE),
      };

    case 'undo': {
      if (!past.length) return shape;
      const last = past[past.length - 1];
      return { state: last.state, past: past.slice(0, -1) };
    }

    default:
      return shape;
  }
}

export function loadInitial(): StoreShape {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as ChronicleState;
      if (Array.isArray(parsed.events) && Array.isArray(parsed.sources)) {
        return { state: parsed, past: [] };
      };
    }
  } catch {
    // 本地缓存损坏时回退到演示数据
  }
  return { state: structuredClone(SEED_STATE), past: [] };
}

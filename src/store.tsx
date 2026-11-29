import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  type ReactNode,
} from 'react';
import type {
  AppState,
  Audience,
  HistoryEntry,
  Route,
  Settings,
  Stop,
} from './types';
import { createInitialState } from './seed';

const STORAGE_KEY = 'museum-guide-proofread:draft:v1';

export interface EditSpeechInput {
  stopId: string;
  /** null = 改公共讲词 */
  routeId: string | null;
  audience: Audience;
  text: string;
  scope: 'public' | 'route';
}

interface RestoreInput {
  stopId: string;
  routeId: string;
  audience: Audience;
}

type Action =
  | { type: 'edit'; input: EditSpeechInput; prevText: string | null }
  | { type: 'restore'; input: RestoreInput; prevText: string | null }
  | { type: 'setSettings'; settings: Settings }
  | { type: 'setSharedNote'; note: string }
  | { type: 'setRouteOrder'; routeId: string; stopCodes: string[] }
  | { type: 'replaceAll'; state: AppState }
  | { type: 'resetAll' }
  | { type: 'clearHistory' };

let historySeq = 0;
const newHistoryId = () =>
  `h-${Date.now()}-${(historySeq++).toString(36)}`;

function pushHistory(state: AppState, entry: Omit<HistoryEntry, 'id' | 'at'>): AppState {
  const full: HistoryEntry = { ...entry, id: newHistoryId(), at: Date.now() };
  return { ...state, history: [full, ...state.history].slice(0, 200) };
}

function patchStop(stops: Stop[], stopId: string, fn: (s: Stop) => Stop): Stop[] {
  return stops.map((s) => (s.id === stopId ? fn(s) : s));
}

function patchRoute(routes: Route[], routeId: string, fn: (r: Route) => Route): Route[] {
  return routes.map((r) => (r.id === routeId ? fn(r) : r));
}

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'edit': {
      const { input, prevText } = action;
      const version = { text: input.text, updatedAt: Date.now() };
      let next: AppState;

      if (input.scope === 'public' || input.routeId === null) {
        next = {
          ...state,
          stops: patchStop(state.stops, input.stopId, (s) => ({
            ...s,
            speech: { ...s.speech, [input.audience]: version },
          })),
        };
        next = pushHistory(next, {
          routeId: null,
          stopId: input.stopId,
          audience: input.audience,
          action: 'edit',
          scope: 'public',
          prevText,
          nextText: input.text,
          note: '编辑公共讲词',
        });
        return next;
      }

      next = {
        ...state,
        routes: patchRoute(state.routes, input.routeId, (r) => {
          const existing = r.overrides.find((o) => o.stopId === input.stopId);
          const speech = {
            ...(existing?.speech ?? {}),
            [input.audience]: version,
          };
          const others = r.overrides.filter((o) => o.stopId !== input.stopId);
          return {
            ...r,
            overrides: [...others, { stopId: input.stopId, speech }],
          };
        }),
      };
      next = pushHistory(next, {
        routeId: input.routeId,
        stopId: input.stopId,
        audience: input.audience,
        action: 'edit',
        scope: 'route',
        prevText,
        nextText: input.text,
        note: '保存为线路独有版本',
      });
      return next;
    }

    case 'restore': {
      const { input, prevText } = action;
      const route = state.routes.find((r) => r.id === input.routeId);
      const override = route?.overrides.find((o) => o.stopId === input.stopId);
      if (!route || !override) return state;

      const speech = { ...override.speech };
      delete speech[input.audience];
      const next = {
        ...state,
        routes: patchRoute(state.routes, input.routeId, (r) => ({
          ...r,
          overrides:
            Object.keys(speech).length === 0
              ? r.overrides.filter((o) => o.stopId !== input.stopId)
              : r.overrides.map((o) =>
                  o.stopId === input.stopId ? { ...o, speech } : o,
                ),
        })),
      };
      return pushHistory(next, {
        routeId: input.routeId,
        stopId: input.stopId,
        audience: input.audience,
        action: 'restore',
        scope: 'route',
        prevText,
        nextText: null,
        note: '恢复公共内容（独立版本已留痕）',
      });
    }

    case 'setSettings':
      return { ...state, settings: action.settings };

    case 'setSharedNote':
      return { ...state, sharedNote: action.note };

    case 'setRouteOrder':
      return {
        ...state,
        routes: patchRoute(state.routes, action.routeId, (r) => ({
          ...r,
          stopCodes: action.stopCodes,
        })),
      };

    case 'replaceAll':
      return action.state;

    case 'resetAll':
      return createInitialState();

    case 'clearHistory':
      return { ...state, history: [] };

    default:
      return state;
  }
}

function loadInitial(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialState();
    const parsed = JSON.parse(raw) as AppState;
    if (parsed.version !== 1 || !Array.isArray(parsed.stops)) {
      return createInitialState();
    }
    return parsed;
  } catch {
    return createInitialState();
  }
}

interface Store {
  state: AppState;
  dispatch: React.Dispatch<Action>;
}

const StoreContext = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, loadInitial);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // 存储满或隐私模式时静默失败，不影响当前会话
    }
  }, [state]);

  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore 必须在 StoreProvider 内使用');
  return ctx;
}

/** 导出为 JSON 文件 */
export function exportState(state: AppState): void {
  const blob = new Blob([JSON.stringify(state, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `guide-draft-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** 校验导入文件，返回可读的错误信息；并把可选字段补齐，保证旧草稿也能打开 */
export function validateImport(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return '文件不是 JSON 对象';
  const s = raw as Partial<AppState>;
  if (s.version !== 1) return '版本号不匹配（需要 version: 1）';
  if (!Array.isArray(s.stops)) return '缺少 stops 数组';
  if (!Array.isArray(s.routes)) return '缺少 routes 数组';
  for (const stop of s.stops) {
    if (!stop.id || !stop.code || !stop.title) return '存在字段不完整的停靠点';
  }
  for (const route of s.routes) {
    if (!route.id || !Array.isArray(route.stopCodes)) {
      return '存在字段不完整的线路';
    }
  }
  return null;
}

/** 导入前归一化：补齐老版本 / 手工导出时可能缺失的可选字段 */
export function normalizeImport(raw: AppState): AppState {
  return {
    ...raw,
    sharedNote: raw.sharedNote ?? '',
    history: Array.isArray(raw.history) ? raw.history : [],
    settings: { childFallback: raw.settings?.childFallback ?? 'normal' },
    stops: raw.stops.map((s) => ({ ...s, speech: s.speech ?? {} })),
    routes: raw.routes.map((r) => ({
      ...r,
      description: r.description ?? '',
      overrides: Array.isArray(r.overrides) ? r.overrides : [],
    })),
  };
}

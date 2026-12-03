/**
 * 极简全局 store（useSyncExternalStore）。
 * 不引入状态库：面板开关、输入词、最近执行、时序日志、两个示例页的交互状态都在这里，
 * 这样面板里的命令动作与页面组件操作的是同一份状态，执行结果立刻可见。
 */
import { useSyncExternalStore } from 'react';
import type { AppState, Toast, ToastKind, TraceEvent, TraceTone } from './types';

const STORAGE_KEY = 'workshop-command-palette-v1';
const TRACE_LIMIT = 80;
const RECENT_LIMIT = 8;

let idSeq = 1;
const nextId = () => idSeq++;

function loadPersisted(): Pick<AppState, 'theme' | 'recent'> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { theme: 'light', recent: [] };
    const parsed = JSON.parse(raw) as Partial<AppState>;
    return {
      theme: parsed.theme === 'dark' ? 'dark' : 'light',
      recent: Array.isArray(parsed.recent) ? parsed.recent.slice(0, RECENT_LIMIT) : [],
    };
  } catch {
    return { theme: 'light', recent: [] };
  }
}

const persisted = loadPersisted();

const initialState: AppState = {
  theme: persisted.theme,
  sidebarCollapsed: false,
  mobileNavOpen: false,
  helpOpen: false,
  paletteOpen: false,
  paletteQuery: '',
  traceOpen: false,
  directoryFault: false,
  retryNonce: 0,
  toasts: [],
  recent: persisted.recent,
  trace: [],
  home: { scheduleRead: {} },
  equipment: {
    filter: 'all',
    checks: {
      lock: false,
      lubrication: false,
      blade: false,
      grounding: false,
      emergencyStop: false,
    },
    inspecting: false,
    progress: 0,
    log: [],
  },
};

type Listener = () => void;

class WorkshopStore {
  state: AppState = initialState;
  private listeners = new Set<Listener>();
  private toastTimers = new Map<number, ReturnType<typeof setTimeout>>();

  getState = (): AppState => this.state;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** 合并 patch；也支持函数式更新。 */
  set = (patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void => {
    const next = typeof patch === 'function' ? patch(this.state) : patch;
    this.state = { ...this.state, ...next };
    this.listeners.forEach((l) => l());
    this.persist();
  };

  private persist(): void {
    try {
      const { theme, recent } = this.state;
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ theme, recent }));
    } catch {
      /* 隐私模式 / 存储不可用时静默降级 */
    }
  }

  addToast = (kind: ToastKind, title: string, detail?: string, ttl = 4600): number => {
    const toast: Toast = { id: nextId(), kind, title, detail };
    this.set({ toasts: [...this.state.toasts, toast].slice(-4) });
    const timer = setTimeout(() => {
      this.dismissToast(toast.id);
    }, ttl);
    this.toastTimers.set(toast.id, timer);
    return toast.id;
  };

  dismissToast = (id: number): void => {
    const timer = this.toastTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.toastTimers.delete(id);
    }
    this.set({ toasts: this.state.toasts.filter((t) => t.id !== id) });
  };

  addTrace = (phase: string, message: string, tone: TraceTone = 'info'): void => {
    const event: TraceEvent = { id: nextId(), at: Date.now(), phase, message, tone };
    this.set({ trace: [...this.state.trace, event].slice(-TRACE_LIMIT) });
  };

  clearTrace = (): void => this.set({ trace: [] });

  /** 记录一次最近执行（同一命令去重并置顶）。 */
  pushRecent = (entry: AppState['recent'][number]): void => {
    this.set((s) => ({
      recent: [entry, ...s.recent.filter((e) => e.commandId !== entry.commandId)].slice(0, RECENT_LIMIT),
    }));
  };
}

export const store = new WorkshopStore();

/** 订阅整个 state（状态规模小，直接整体订阅最简单可靠）。 */
export function useAppState(): AppState {
  return useSyncExternalStore(store.subscribe, store.getState);
}

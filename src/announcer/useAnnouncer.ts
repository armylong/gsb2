import { useEffect, useMemo, useRef, useState } from 'react';
import { AnnouncerEngine } from './AnnouncerEngine';
import type { Announcement, LogEntry, Scope, StatusMessage } from './types';

const MAX_REGION_ITEMS = 8;
const MAX_LOGS = 200;

export interface AnnouncerApi {
  scope: Scope;
  politeItems: Announcement[];
  assertiveItems: Announcement[];
  logs: LogEntry[];
  /** 后台消息入口（模拟后端推送） */
  ingest: (message: StatusMessage) => void;
  setScope: (scope: Scope) => void;
  reset: () => void;
  clearLogs: () => void;
}

/**
 * 把纯引擎接到 React：
 * - 引擎事件同步到 state，状态区域组件只做渲染；
 * - 引擎本身在 useRef 里创建，重渲染不会重置队列；
 * - 状态区域内容变化不抢焦点，焦点始终留在用户正在操作的控件上。
 */
export function useAnnouncer(): AnnouncerApi {
  const engineRef = useRef<AnnouncerEngine | null>(null);
  if (engineRef.current === null) {
    engineRef.current = new AnnouncerEngine();
  }
  const engine = engineRef.current;

  const [scope, setScopeState] = useState<Scope>('main');
  const [politeItems, setPolite] = useState<Announcement[]>([]);
  const [assertiveItems, setAssertive] = useState<Announcement[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  // 订阅随组件生命周期建立/清理，引擎本身存活在 ref 中
  useEffect(() => {
    const unsubscribe = engine.subscribe((event) => {
      if (event.type === 'announcement') {
        const a = event.announcement;
        if (a.region === 'polite') {
          setPolite((prev) => [...prev, a].slice(-MAX_REGION_ITEMS));
        } else if (a.region === 'assertive') {
          setAssertive((prev) => [...prev, a].slice(-MAX_REGION_ITEMS));
        }
      } else if (event.type === 'log') {
        setLogs((prev) => [...prev, event.entry].slice(-MAX_LOGS));
      } else if (event.type === 'scope') {
        setScopeState(event.scope);
      }
    });
    return unsubscribe;
  }, [engine]);

  return useMemo<AnnouncerApi>(
    () => ({
      scope,
      politeItems,
      assertiveItems,
      logs,
      ingest: (message) => engine.ingest(message),
      setScope: (next) => engine.setScope(next),
      reset: () => {
        engine.reset();
        setPolite([]);
        setAssertive([]);
        setLogs([]);
      },
      clearLogs: () => setLogs([]),
    }),
    [engine, scope, politeItems, assertiveItems, logs],
  );
}

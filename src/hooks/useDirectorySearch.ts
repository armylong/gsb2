/**
 * 目录检索 hook：轮次守卫 + 全局时序日志。
 * 每一轮查询（改词 / 重试 / 故障开关变化 / 面板重新打开）都拿到新轮次号；
 * 响应（成功或失败）回来时若轮次已过期，只写一条 stale 日志然后丢弃，
 * 绝不能 setState 覆盖当前这一轮的结果。
 */
import { useEffect, useRef, useState } from 'react';
import { DirectoryError, searchDirectory } from '../data/directory';
import { RoundGuard } from '../search/round';
import { store } from '../store';
import type { Command } from '../types';

export type DirectoryStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface DirectoryState {
  status: DirectoryStatus;
  items: Command[];
  error: string | null;
  profile: string | null;
}

const IDLE: DirectoryState = { status: 'idle', items: [], error: null, profile: null };

export function useDirectorySearch(query: string, open: boolean, retryNonce: number, fault: boolean) {
  const [state, setState] = useState<DirectoryState>(IDLE);
  const guardRef = useRef<RoundGuard | null>(null);
  if (guardRef.current === null) guardRef.current = new RoundGuard();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const guard = guardRef.current!;
    const round = guard.next();
    const q = query;

    // 新一轮：保留旧列表作为刷新底图？这里清空成 loading 更能体现「本轮」；
    // 但为了高亮留在同一条，行的 key 稳定，loading 时不卸载站点分组。
    setState((prev) => ({ ...prev, status: 'loading', error: null }));
    store.addTrace(
      'dir:request',
      `目录查询 #${round} 发出：q=${JSON.stringify(q)}${fault ? '，故障开关=开' : ''}`,
      'info',
    );

    searchDirectory(q, { fault })
      .then((result) => {
        if (!mountedRef.current) return;
        if (!guard.isCurrent(round)) {
          store.addTrace(
            'dir:stale',
            `目录响应 #${round} 晚到被丢弃（q=${JSON.stringify(q)}，profile=${result.profile}，耗时 ${result.delayMs}ms；当前轮次 #${guard.current()}）——未覆盖眼下结果`,
            'stale',
          );
          if (/race-slow|slow|慢车/.test(q) && guard.current() > round) {
            store.addToast(
              'success',
              '竞态演示：慢响应已被拦截',
              `2.6 秒前的慢搜索（${q}）比新一轮更晚回来，轮次守卫丢弃了它，面板仍显示当前搜索结果。`,
              6000,
            );
            store.addTrace(
              'demo:conclusion',
              '✅ 演示结论：慢结果没有覆盖新搜索。快速改词、换页、关掉重开、只重试目录时同样安全。',
              'demo',
            );
          }
          return;
        }
        setState({ status: 'ready', items: result.items, error: null, profile: result.profile });
        store.addTrace(
          'dir:resolved',
          `目录响应 #${round} 生效：${result.items.length} 条，耗时 ${result.delayMs}ms，profile=${result.profile}`,
          'ok',
        );
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return;
        if (!guard.isCurrent(round)) {
          const msg = err instanceof Error ? err.message : String(err);
          store.addTrace('dir:stale', `目录失败响应 #${round} 晚到被丢弃：${msg}`, 'stale');
          return;
        }
        const message = err instanceof DirectoryError ? err.message : '目录查询失败，请稍后重试';
        setState({ status: 'error', items: [], error: message, profile: null });
        store.addTrace('dir:error', `目录请求 #${round} 失败：${message}`, 'error');
      });
  }, [query, open, retryNonce, fault]);

  const retry = (): void => {
    store.set((s) => ({ retryNonce: s.retryNonce + 1 }));
    store.addTrace('dir:retry', `用户点击「重试目录」：仅重跑目录组，q=${JSON.stringify(store.getState().paletteQuery)}`, 'info');
  };

  return { ...state, retry };
}

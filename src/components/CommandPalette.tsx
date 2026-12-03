/**
 * 快捷命令面板。
 *
 * 关键行为对照需求：
 * - 任意页面共用：开关状态在全局 store，⌘K/Ctrl+K 与头部入口都走 palette.ts；
 * - 三组命令 + 最近执行：本站常用（同步）/ 当前页可用（同步）/ 模拟目录（异步轮次安全），
 *   搜索时额外把「其他页面的专属命令」作为不可用分组列出；
 * - 匹配位置可见：match.ts 给出字段级区间，行内 <mark> 高亮并显示命中字段 chips；
 * - 不可用命令（跨页的页面级命令 / 最近记录）可被高亮但回车只提示、绝不执行；
 * - 高亮保持：activeKey 按命令稳定 key 留存；消失时落到原分组首条，再不行落首条；
 * - 焦点：打开时记录 document.activeElement，关闭后还原（元素已卸载则回到面板触发按钮）；
 * - 目录竞态：useDirectorySearch 的 RoundGuard 保证旧响应不覆盖新一轮。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { store, useAppState } from '../store';
import { closePalette } from '../palette';
import { useHashRoute } from '../router';
import { ALL_COMMANDS, COMMAND_REGISTRY, COMMON_COMMANDS, getPageCommands } from '../data/commands';
import { pageTitle } from '../data/docs';
import { useDirectorySearch, type DirectoryStatus } from '../hooks/useDirectorySearch';
import { matchQuery, type MatchResult, type Searchable } from '../search/match';
import { runAction, type ActionResult } from '../actions';
import { Highlighted, formatWhen } from './Highlight';
import { TraceLog } from './TraceLog';
import type { Command, CommandSource, GroupId, RecentEntry } from '../types';

interface PaletteRow {
  key: string;
  command: Command;
  groupId: GroupId;
  match?: MatchResult;
  disabled: boolean;
  blockedReason?: string;
  recent?: RecentEntry;
}

interface PaletteGroup {
  id: GroupId;
  label: string;
  rows: PaletteRow[];
  dirStatus?: DirectoryStatus;
  dirError?: string | null;
}

function searchableOf(cmd: Command): Searchable {
  return {
    title: cmd.title,
    aliases: cmd.aliases,
    keywords: cmd.keywords,
    description: cmd.description,
    sourceLabel: cmd.source.label,
  };
}

/** 最近记录在注册表找不到时（理论上不会）用快照拼一个可渲染的命令。 */
function fallbackCommand(entry: RecentEntry): Command {
  return {
    id: entry.commandId,
    title: entry.title,
    aliases: [],
    keywords: [],
    description: entry.summary,
    source: { kind: entry.sourceKind, pageId: entry.pageId, label: entry.sourceLabel },
    action: { type: 'unknown' },
    icon: entry.icon || '🕘',
    pageId: entry.pageId,
  };
}

export function rowDomId(key: string): string {
  return `palette-row-${key.replace(/[^a-zA-Z0-9]+/g, '-')}`;
}

function SourceBadge({ source }: { source: CommandSource }) {
  const cls = source.kind === 'directory' ? 'badge badge-dir' : source.kind === 'page' ? 'badge badge-page' : 'badge badge-common';
  const text = source.kind === 'directory' ? `目录 · ${source.catalog ?? '知识目录'}` : source.label;
  return (
    <span className={cls} title={source.label}>
      {text}
    </span>
  );
}

function RowSecondary({ row }: { row: PaletteRow }) {
  const c = row.command;
  if (row.disabled) {
    return <span className="cmd-meta cmd-meta-warn">⛔ {row.blockedReason}</span>;
  }
  if (row.recent) {
    return <span className="cmd-meta">🕘 最近执行回执：{row.recent.summary}</span>;
  }
  const m = row.match;
  if (m && m.hits.length > 0) {
    const chips = Array.from(new Set(m.hits.map((h) => h.label))).slice(0, 4);
    const snippetHit =
      m.hits.find((h) => h.field === 'alias') ??
      m.hits.find((h) => h.field === 'keywords') ??
      m.hits.find((h) => h.field === 'description');
    return (
      <span className="cmd-meta">
        <span className="match-chips">
          {chips.map((label) => (
            <i key={label} className="match-chip">{label}命中</i>
          ))}
        </span>
        {snippetHit && (
          <span className="match-snippet">
            <Highlighted text={snippetHit.text} ranges={snippetHit.ranges} />
          </span>
        )}
      </span>
    );
  }
  return <span className="cmd-meta">{c.description}</span>;
}

interface RowViewProps {
  row: PaletteRow;
  active: boolean;
  onActivate: (row: PaletteRow) => void;
  onHover: (key: string) => void;
  rowRef: (el: HTMLElement | null) => void;
}

function RowView({ row, active, onActivate, onHover, rowRef }: RowViewProps) {
  const c = row.command;
  const titleRanges = row.match?.hits.find((h) => h.field === 'title')?.ranges;
  return (
    <div
      id={rowDomId(row.key)}
      ref={rowRef}
      role="option"
      aria-selected={active}
      aria-disabled={row.disabled || undefined}
      className={`cmd-row${active ? ' is-active' : ''}${row.disabled ? ' is-disabled' : ''}`}
      data-row-key={row.key}
      onMouseEnter={() => onHover(row.key)}
      onClick={() => onActivate(row)}
    >
      <span className="cmd-icon" aria-hidden="true">{c.icon}</span>
      <span className="cmd-body">
        <span className="cmd-title">
          <Highlighted text={c.title} ranges={titleRanges} />
        </span>
        <RowSecondary row={row} />
      </span>
      <span className="cmd-tags">
        {row.recent && <span className="cmd-time">{formatWhen(row.recent.at)}</span>}
        {row.disabled ? <span className="badge badge-warn">当前页不可用</span> : <SourceBadge source={c.source} />}
        {active && !row.disabled && <span className="enter-hint" aria-hidden="true">↵</span>}
      </span>
    </div>
  );
}

export function CommandPalette() {
  const state = useAppState();
  const route = useHashRoute();
  const open = state.paletteOpen;
  const query = state.paletteQuery;
  const q = query.trim();
  const currentPageTitle = pageTitle(route);

  const dir = useDirectorySearch(query, open, state.retryNonce, state.directoryFault);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const rowEls = useRef(new Map<string, HTMLElement>());
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const firstOpenEffectRef = useRef(true);
  const noticeTimerRef = useRef<number | null>(null);

  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'warn' | 'info'; text: string } | null>(null);
  const [running, setRunning] = useState(false);
  const lastGroupRef = useRef<GroupId | null>(null);

  // —— 分组与行（同步的本站两组 + 跨页警示组 + 异步目录组 + 空输入时的最近组）——
  const recentGroup = useMemo<PaletteGroup | null>(() => {
    if (q !== '' || state.recent.length === 0) return null;
    const rows: PaletteRow[] = state.recent.map((entry) => {
      const cmd = COMMAND_REGISTRY.get(entry.commandId) ?? fallbackCommand(entry);
      const unavailable = Boolean(entry.pageId && entry.pageId !== route);
      const reason = unavailable
        ? `「${entry.title}」属于《${entry.pageTitle ?? entry.pageId}》页；你现在在《${currentPageTitle}》，离开原页面后该命令已失效。`
        : undefined;
      return {
        key: `recent:${entry.commandId}`,
        command: cmd,
        groupId: 'recent',
        disabled: unavailable,
        blockedReason: reason,
        recent: entry,
      };
    });
    return { id: 'recent', label: '最近执行 · 清空输入后可继续使用（最多 8 条，本地留存）', rows };
  }, [q, state.recent, route, currentPageTitle]);

  const commonGroup = useMemo<PaletteGroup>(() => {
    const picked = q
      ? COMMON_COMMANDS.map((c) => ({ c, m: matchQuery(q, searchableOf(c)) }))
          .filter((x): x is { c: Command; m: MatchResult } => x.m !== null)
          .sort((a, b) => b.m.score - a.m.score)
      : COMMON_COMMANDS.map((c) => ({ c, m: undefined }));
    return {
      id: 'common',
      label: '本站常用 · 任意页面可用',
      rows: picked.map(({ c, m }) => ({ key: `common:${c.id}`, command: c, groupId: 'common' as GroupId, match: m ?? undefined, disabled: false })),
    };
  }, [q]);

  const pageGroup = useMemo<PaletteGroup>(() => {
    const cmds = getPageCommands(route);
    const picked = q
      ? cmds.map((c) => ({ c, m: matchQuery(q, searchableOf(c)) }))
          .filter((x): x is { c: Command; m: MatchResult } => x.m !== null)
          .sort((a, b) => b.m.score - a.m.score)
      : cmds.map((c) => ({ c, m: undefined }));
    return {
      id: 'page',
      label: `当前页可用 · 《${currentPageTitle}》`,
      rows: picked.map(({ c, m }) => ({ key: `page:${c.id}`, command: c, groupId: 'page' as GroupId, match: m ?? undefined, disabled: false })),
    };
  }, [q, route, currentPageTitle]);

  const otherPageGroup = useMemo<PaletteGroup | null>(() => {
    if (!q) return null;
    const others = ALL_COMMANDS.filter((c) => c.source.kind === 'page' && c.pageId && c.pageId !== route);
    const picked = others
      .map((c) => ({ c, m: matchQuery(q, searchableOf(c)) }))
      .filter((x): x is { c: Command; m: MatchResult } => x.m !== null)
      .sort((a, b) => b.m.score - a.m.score);
    if (picked.length === 0) return null;
    return {
      id: 'other-page',
      label: `其他页面的命令 · 当前在《${currentPageTitle}》不可用（搜到也不能执行）`,
      rows: picked.map(({ c, m }) => ({
        key: `other:${c.id}`,
        command: c,
        groupId: 'other-page' as GroupId,
        match: m,
        disabled: true,
        blockedReason: `该命令仅在《${pageTitle(c.pageId!)}》页可用，当前位于《${currentPageTitle}》；请先前往对应页面再执行。`,
      })),
    };
  }, [q, route, currentPageTitle]);

  const directoryGroup = useMemo<PaletteGroup>(
    () => ({
      id: 'directory',
      label: q ? `目录查询 · 模拟知识目录` : '目录推荐 · 模拟知识目录（内置延迟）',
      rows: dir.items.map((c) => ({
        key: `dir:${c.id}`,
        command: c,
        groupId: 'directory' as GroupId,
        match: matchQuery(q, searchableOf(c)) ?? undefined,
        disabled: false,
      })),
      dirStatus: dir.status,
      dirError: dir.error,
    }),
    [dir, q],
  );

  const groups = useMemo<PaletteGroup[]>(() => {
    const list: PaletteGroup[] = [];
    if (recentGroup) list.push(recentGroup);
    if (commonGroup.rows.length > 0) list.push(commonGroup);
    if (pageGroup.rows.length > 0) list.push(pageGroup);
    if (otherPageGroup) list.push(otherPageGroup);
    list.push(directoryGroup);
    return list;
  }, [recentGroup, commonGroup, pageGroup, otherPageGroup, directoryGroup]);

  const rows = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const rowsSignature = rows.map((r) => r.key).join('|');
  const activeRow = rows.find((r) => r.key === activeKey) ?? null;

  // 给全局键盘监听读取最新值用的 refs（监听只在 open 时注册一次）。
  const rowsRef = useRef<PaletteRow[]>(rows);
  rowsRef.current = rows;
  const activeKeyRef = useRef<string | null>(activeKey);
  activeKeyRef.current = activeKey;
  const activateRowRef = useRef<(row: PaletteRow) => void>(() => {});

  // —— 高亮保持：同一条还在就不动；没了就去原分组首条；原分组也没了就落首条。
  // 每次重新打开（含换页后重开）都从第一条开始——空输入时第一条正是最近执行。 ——
  const prevOpenRef = useRef(false);
  useEffect(() => {
    if (!open) {
      prevOpenRef.current = false;
      return;
    }
    const justOpened = !prevOpenRef.current;
    prevOpenRef.current = true;
    if (rows.length === 0) {
      setActiveKey(null);
      return;
    }
    setActiveKey((prev) => {
      if (justOpened) return rows[0].key;
      if (prev && rows.some((r) => r.key === prev)) return prev;
      const preferred = lastGroupRef.current;
      const fallback = rows.find((r) => r.groupId === preferred) ?? rows[0];
      return fallback.key;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowsSignature, open]);

  useEffect(() => {
    if (activeRow) lastGroupRef.current = activeRow.groupId;
  }, [activeRow]);

  // 用户继续改词时，清掉上一次「命令不可用」的当场提示。
  useEffect(() => {
    setNotice(null);
  }, [query]);

  // 高亮行滚动到列表可视区（手动计算，避免带动背后页面滚动）。
  useEffect(() => {
    if (!activeKey) return;
    const el = rowEls.current.get(activeKey);
    const list = listRef.current;
    if (!el || !list) return;
    const er = el.getBoundingClientRect();
    const lr = list.getBoundingClientRect();
    if (er.top < lr.top + 4) list.scrollTop -= lr.top + 4 - er.top;
    else if (er.bottom > lr.bottom - 4) list.scrollTop += er.bottom - (lr.bottom - 4);
  }, [activeKey, rowsSignature]);

  // —— 打开时捕获焦点、锁滚动；关闭后还原焦点到打开前的控件 ——
  useEffect(() => {
    if (open) {
      prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setNotice(null);
      document.body.style.overflow = 'hidden';
      const t = window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
      return () => window.clearTimeout(t);
    }
    document.body.style.overflow = '';
    if (firstOpenEffectRef.current) {
      firstOpenEffectRef.current = false;
      return;
    }
    const prev = prevFocusRef.current;
    if (prev && prev.isConnected && prev !== document.body) {
      prev.focus({ preventScroll: true });
    } else {
      document.querySelector<HTMLElement>('[data-palette-trigger]')?.focus({ preventScroll: true });
    }
  }, [open]);

  // 统一的全局键盘处理（面板打开期间）：
  // Esc=有词先清空/空词关闭；↑↓=循环移动高亮；Enter=执行当前高亮。
  // 挂在 window 上而不是输入框上，焦点落在 body 或面板按钮时键盘流程也不断。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (store.getState().paletteQuery) store.set({ paletteQuery: '' });
        else closePalette();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const list = rowsRef.current;
        if (list.length === 0) return;
        const idx = list.findIndex((r) => r.key === activeKeyRef.current);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx = idx === -1 ? (delta > 0 ? 0 : list.length - 1) : (idx + delta + list.length) % list.length;
        setActiveKey(list[nextIdx].key);
        return;
      }
      if (e.key === 'Enter') {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        // 焦点在按钮 / 链接上时交给原生点击（如「重试目录」），避免重复触发
        if (tag === 'BUTTON' || tag === 'A' || target?.isContentEditable) return;
        e.preventDefault();
        const list = rowsRef.current;
        const row = list.find((r) => r.key === activeKeyRef.current) ?? list[0];
        if (row) activateRowRef.current(row);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  useEffect(() => {
    return () => {
      document.body.style.overflow = '';
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const activateRow = async (row: PaletteRow) => {
    if (running) return;
    if (row.disabled) {
      const text = row.blockedReason ?? '该命令在当前页面不可用。';
      setNotice({ tone: 'warn', text });
      store.addTrace('blocked', `拦截不可用命令「${row.command.title}」（${row.key}）：${text}`, 'warn');
      store.addToast('warn', `「${row.command.title}」当前页不可用`, text, 5600);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = window.setTimeout(() => setNotice(null), 6500);
      return;
    }

    setNotice(null);
    setRunning(true);
    try {
      const cmd = row.command;
      const result: ActionResult = await runAction(cmd.action);

      const entry: RecentEntry = {
        commandId: cmd.id,
        title: cmd.title,
        icon: cmd.icon,
        sourceLabel: cmd.source.label,
        sourceKind: cmd.source.kind,
        pageId: cmd.pageId ?? (cmd.source.kind === 'page' ? cmd.source.pageId : undefined),
        pageTitle: cmd.source.kind === 'page' && cmd.source.pageId ? pageTitle(cmd.source.pageId) : undefined,
        summary: result.message,
        at: Date.now(),
      };
      store.pushRecent(entry);
      store.addTrace(
        'exec',
        `执行「${cmd.title}」[${cmd.id}] → ${result.ok ? '成功' : '未完成'}：${result.message}${result.detail ? `｜${result.detail}` : ''}`,
        result.ok ? 'ok' : 'warn',
      );
      store.addToast(result.ok ? 'success' : 'warn', cmd.title, result.detail ? `${result.message}｜${result.detail}` : result.message);

      if (!cmd.keepOpen && !result.keepOpen) closePalette();
    } finally {
      setRunning(false);
    }
  };
  activateRowRef.current = (row: PaletteRow) => {
    void activateRow(row);
  };

  const registerRowRef = (key: string) => (el: HTMLElement | null) => {
    if (el) rowEls.current.set(key, el);
    else rowEls.current.delete(key);
  };

  const handleRetryDirectory = () => {
    dir.retry();
    inputRef.current?.focus();
  };

  if (!open) return null;

  const activeDomId = activeKey ? rowDomId(activeKey) : undefined;

  return createPortal(
    <div
      className="palette-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closePalette();
      }}
    >
      <div
        className="palette-panel"
        role="dialog"
        aria-modal="true"
        aria-label="快捷命令面板"
      >
        <div className="palette-search">
          <svg className="search-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M21 21l-4.3-4.3M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15Z" />
          </svg>
          <input
            ref={inputRef}
            className="palette-input"
            value={query}
            onChange={(e) => store.set({ paletteQuery: e.target.value })}
            placeholder="输一两个字、别称或片段：安全 / 值班 / dark / 导出 / race-slow"
            aria-label="搜索命令"
            aria-autocomplete="list"
            aria-controls="palette-list"
            aria-activedescendant={activeDomId}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
          />
          {query && (
            <button type="button" className="input-clear" aria-label="清空输入" onClick={() => { store.set({ paletteQuery: '' }); inputRef.current?.focus(); }}>
              ×
            </button>
          )}
          <kbd className="input-kbd">ESC</kbd>
        </div>

        {notice && (
          <div className={`palette-notice notice-${notice.tone}`} role="alert">
            <span aria-hidden="true">⚠️</span>
            <span>{notice.text}</span>
          </div>
        )}

        <div className="palette-list" id="palette-list" ref={listRef} role="listbox" aria-label="命令结果">
          {groups.map((group) => (
            <div className="cmd-group" key={group.id + group.label} role="group" aria-label={group.label}>
              <div className="cmd-group-label">
                <span>{group.label}</span>
                {group.rows.length > 0 && <span className="group-count">{group.rows.length}</span>}
              </div>

              {group.rows.map((row) => (
                <RowView
                  key={row.key}
                  row={row}
                  active={row.key === activeKey}
                  onActivate={(r) => void activateRow(r)}
                  onHover={(key) => setActiveKey(key)}
                  rowRef={registerRowRef(row.key)}
                />
              ))}

              {group.id === 'directory' && group.dirStatus === 'loading' && group.rows.length === 0 && (
                <div className="dir-skeleton" aria-label="目录加载中">
                  {[0, 1, 2].map((i) => (
                    <div className="skeleton-row" key={i}>
                      <span className="skeleton-icon" />
                      <span className="skeleton-lines">
                        <span className="skeleton-line w-40" />
                        <span className="skeleton-line w-70" />
                      </span>
                    </div>
                  ))}
                  <div className="dir-loading-hint">正在查询模拟目录（普通约 0.4–0.7s，慢样例 2.6s）…</div>
                </div>
              )}

              {group.id === 'directory' && group.dirStatus === 'error' && (
                <div className="dir-error" role="alert">
                  <div className="dir-error-text">
                    <strong>目录查询失败</strong>
                    <p>{group.dirError}</p>
                    <p className="dir-error-note">本站常用与当前页命令不受影响，可只重试目录。</p>
                  </div>
                  <button type="button" className="btn btn-primary btn-sm" onClick={handleRetryDirectory}>
                    重试目录
                  </button>
                </div>
              )}

              {group.id === 'directory' && group.dirStatus === 'ready' && group.rows.length === 0 && q !== '' && (
                <div className="dir-empty">目录中没有匹配「{q}」的条目；试试别称（如 export、mentor）或更短的词。</div>
              )}
            </div>
          ))}
        </div>

        {state.traceOpen && <TraceLog />}

        <div className="palette-footer">
          <div className="footer-hints">
            <span><kbd>↑</kbd><kbd>↓</kbd> 移动</span>
            <span><kbd>↵</kbd> 执行</span>
            <span><kbd>Esc</kbd> 清空 / 关闭</span>
            {running && <span className="footer-running">执行中…</span>}
          </div>
          <div className="footer-actions">
            <button type="button" className={`footer-btn${state.traceOpen ? ' is-on' : ''}`} onClick={() => store.set({ traceOpen: !state.traceOpen })}>
              {state.traceOpen ? '隐藏时序日志' : '时序日志'}
            </button>
            <button
              type="button"
              className="footer-btn"
              onClick={() => {
                store.set({ helpOpen: true, paletteOpen: false, paletteQuery: '' });
              }}
            >
              快捷键说明
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

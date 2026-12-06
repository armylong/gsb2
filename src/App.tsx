import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MANUAL, MANUAL_SUBTITLE, MANUAL_TITLE } from './data/manual';
import {
  buildHits,
  parseMarkerLink,
  resolveMarker,
  buildMarkerUrl,
  type Hit,
  type MarkerRef,
} from './lib/search';
import { copyText } from './lib/clipboard';
import { isNarrowViewport, prefersReducedMotion, waitForElementById } from './lib/scroll';
import { SearchBar } from './components/SearchBar';
import { ResultPanel } from './components/ResultPanel';
import { Reader } from './components/Reader';
import { MobileDock } from './components/MobileDock';
import { NoticeBanner, Toast, type RestoreNotice } from './components/Notice';

const OPEN_STORAGE_KEY = 'workshop-fold-open-v1';

/** 首次进入时默认展开的路径：卷一 → 第一节 → 第 1 条，让页面有可读正文。 */
function defaultOpenIds(): Set<string> {
  return new Set(['v1', 's11', 'r111']);
}

function loadOpenIds(marker: MarkerRef | null): Set<string> {
  // 有本地记忆时以记忆为准（用户手动关闭的默认展开项不会被默认值复活）；
  // 没有记忆才使用首次进入的默认路径。
  let set: Set<string> | null = null;
  try {
    const raw = window.localStorage.getItem(OPEN_STORAGE_KEY);
    if (raw) {
      const arr: unknown = JSON.parse(raw);
      if (Array.isArray(arr)) {
        set = new Set(arr.filter((id): id is string => typeof id === 'string'));
      }
    }
  } catch {
    // 隐私模式 / 存储不可用时忽略，仅使用内存状态
  }
  if (!set) set = defaultOpenIds();
  // 深链标记指向的路径必须展开（即便本地记忆里它是收起的）
  if (marker) {
    const resolution = resolveMarker(marker, MANUAL, buildHits(MANUAL, marker.q));
    for (const node of resolution.path) set.add(node.id);
  }
  return set;
}

function initialNotice(marker: MarkerRef | null): RestoreNotice | null {
  if (!marker) return null;
  const resolution = resolveMarker(marker, MANUAL, buildHits(MANUAL, marker.q));
  if (resolution.kind === 'hit') {
    return {
      tone: 'success',
      title: '已通过章节标记还原位置',
      message: `已展开 ${resolution.hit.pathText}，并定位到该段第 ${resolution.hit.matchOrdinal + 1} 处命中。`,
    };
  }
  if (resolution.reason === 'missing') {
    return {
      tone: 'warning',
      title: '章节标记不存在或已过期',
      message: `链接中的标记「${marker.c}」在本手册里找不到，已为你退回可读章节《${resolution.chapter.title}》（${resolution.path
        .map((n) => n.code)
        .join(' · ')}）。`,
    };
  }
  if (resolution.reason === 'not-rule') {
    return {
      tone: 'info',
      title: '标记指向的是章节而非具体条款',
      message: `已为你打开章节《${resolution.chapter.title}》及其折页。`,
    };
  }
  return {
    tone: 'warning',
    title: '链接里的命中位置已过期',
    message: `章节标记「${marker.c}」仍然存在，但段落或序号与当前文本不一致，已退回展开可读章节《${resolution.chapter.title}》。`,
  };
}

export default function App() {
  const initialMarker = useMemo<MarkerRef | null>(
    () => (typeof window === 'undefined' ? null : parseMarkerLink(window.location.hash)),
    [],
  );

  const [query, setQuery] = useState<string>(initialMarker?.q ?? '');
  const hits = useMemo<Hit[]>(() => buildHits(MANUAL, query), [query]);

  const [openIds, setOpenIds] = useState<Set<string>>(() => loadOpenIds(initialMarker));
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [jumpedHitId, setJumpedHitId] = useState<string | null>(null);
  const [mobileListOpen, setMobileListOpen] = useState(false);
  const [notice, setNotice] = useState<RestoreNotice | null>(() => initialNotice(initialMarker));
  const [toast, setToast] = useState<string | null>(null);
  const [copiedHitId, setCopiedHitId] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const jumpToken = useRef(0);
  const toastTimer = useRef<number | null>(null);
  const restoreRan = useRef(false);

  // 折页开合状态持久化；清除检索不会触碰它，手动开合始终算数。
  useEffect(() => {
    try {
      window.localStorage.setItem(OPEN_STORAGE_KEY, JSON.stringify([...openIds]));
    } catch {
      // ignore
    }
  }, [openIds]);

  // 每次查询变化：重置选择；并作废旧的在途跳转，杜绝旧结果把视图拉走。
  useEffect(() => {
    jumpToken.current += 1;
    setActiveIndex(hits.length > 0 ? 0 : -1);
    setJumpedHitId(null);
  }, [hits]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  const toggleNode = useCallback((id: string) => {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /** 展开命中所需的整条三层路径；其余折页原样不动。 */
  const ensurePath = useCallback((path: Hit['path']) => {
    setOpenIds((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const node of path) {
        if (!next.has(node.id)) {
          next.add(node.id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const scrollToHitMark = useCallback(async (hitId: string, token: number, focusMark: boolean) => {
    const el = await waitForElementById(`mark-${hitId}`, 1400);
    // 查询已切换或已有更新的跳转：本次滚动作废。
    if (token !== jumpToken.current || !el) return;
    el.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'center',
      inline: 'nearest',
    });
    if (focusMark) {
      el.focus({ preventScroll: true });
    }
  }, []);

  const jumpToHit = useCallback(
    (hit: Hit, opts?: { focusMark?: boolean }) => {
      const token = ++jumpToken.current;
      ensurePath(hit.path);
      setJumpedHitId(hit.id);
      // 窄屏选中结果后收起列表，让原文与底部当前项可见。
      if (isNarrowViewport()) setMobileListOpen(false);
      void scrollToHitMark(hit.id, token, Boolean(opts?.focusMark));
    },
    [ensurePath, scrollToHitMark],
  );

  const selectHit = useCallback(
    (index: number, opts?: { focusMark?: boolean }) => {
      if (hits.length === 0) return;
      const n = hits.length;
      const idx = ((index % n) + n) % n;
      setActiveIndex(idx);
      jumpToHit(hits[idx], opts);
    },
    [hits, jumpToHit],
  );

  /** 键盘上下循环选择；fromIndex 来自结果行自身时以行为准并把焦点跟过去。 */
  const moveSelection = useCallback(
    (delta: number, origin: 'input' | 'list', fromIndex?: number) => {
      if (hits.length === 0) return;
      const base = fromIndex ?? activeIndex;
      let next: number;
      if (origin === 'input' && !jumpedHitId && base === 0) {
        // 刚输入完、还没有真正跳到任何一处时，第一次 ↓ 选第 1 条，第一次 ↑ 选最后一条
        next = delta > 0 ? 0 : hits.length - 1;
      } else {
        next = ((base + delta) % hits.length + hits.length) % hits.length;
      }
      selectHit(next);
      if (origin === 'list') {
        requestAnimationFrame(() => {
          document.getElementById(`result-row-${next}`)?.focus();
        });
      }
    },
    [hits, activeIndex, jumpedHitId, selectHit],
  );

  const handleInputEnter = useCallback(() => {
    if (hits.length === 0) return;
    const idx = jumpedHitId && activeIndex >= 0 ? activeIndex : 0;
    selectHit(idx, { focusMark: true });
  }, [hits, jumpedHitId, activeIndex, selectHit]);

  const handleReturnToText = useCallback(() => {
    const idx = activeIndex >= 0 ? activeIndex : 0;
    if (!hits[idx]) return;
    selectHit(idx, { focusMark: true });
  }, [activeIndex, hits, selectHit]);

  const handleClear = useCallback(() => {
    setQuery('');
    inputRef.current?.focus();
  }, []);

  const handleCopyHit = useCallback(
    async (hit: Hit) => {
      const url = buildMarkerUrl(hit, query);
      const ok = await copyText(url);
      if (ok) {
        setCopiedHitId(hit.id);
        showToast('已复制含章节标记的链接，新页面打开可还原同一处');
        window.setTimeout(() => {
          setCopiedHitId((curr) => (curr === hit.id ? null : curr));
        }, 2200);
      } else {
        showToast('复制失败，请从地址栏复制当前链接');
      }
    },
    [query, showToast],
  );

  // 全局快捷键：/ 聚焦搜索；窄屏抽屉打开时 Esc 收起。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (e.key === '/' && !typing) {
        e.preventDefault();
        inputRef.current?.focus();
      }
      if (e.key === 'Escape' && mobileListOpen) {
        setMobileListOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileListOpen]);

  // 深链一次性还原：精确命中 → 展开路径并滚动；过期/不存在 → 退回可读章节。
  useEffect(() => {
    if (restoreRan.current) return;
    restoreRan.current = true;
    const marker = initialMarker;
    if (!marker) return;
    const resolution = resolveMarker(marker, MANUAL, hits);
    if (resolution.kind === 'hit') {
      const idx = hits.findIndex((h) => h.id === resolution.hit.id);
      if (idx >= 0) {
        setActiveIndex(idx);
        jumpToHit(resolution.hit);
      }
    } else {
      const headerId = `fold-header-${resolution.chapter.id}`;
      requestAnimationFrame(() => {
        document.getElementById(headerId)?.scrollIntoView({
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          block: 'center',
        });
      });
    }
    // 仅在挂载时执行一次；hits 即由初始 marker.q 派生。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="app">
      <header className="app-header">
        <div className="header-inner">
          <div className="brand-mark" aria-hidden="true">
            坊
          </div>
          <div className="brand-text">
            <h1>{MANUAL_TITLE}</h1>
            <p>{MANUAL_SUBTITLE}</p>
          </div>
          <div className="header-badge">React + TypeScript 本地说明页</div>
        </div>
      </header>

      <div className="search-wrap">
        <SearchBar
          query={query}
          resultCount={hits.length}
          hasQuery={query.trim().length > 0}
          inputRef={inputRef}
          onChange={setQuery}
          onClear={handleClear}
          onArrowDown={() => moveSelection(1, 'input')}
          onArrowUp={() => moveSelection(-1, 'input')}
          onEnter={handleInputEnter}
        />
      </div>

      {notice && (
        <div className="notice-wrap">
          <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />
        </div>
      )}

      <div className="layout">
        <ResultPanel
          hits={hits}
          activeIndex={activeIndex}
          query={query}
          copiedHitId={copiedHitId}
          mobileOpen={mobileListOpen}
          onCloseMobile={() => setMobileListOpen(false)}
          onSelect={selectHit}
          onMove={moveSelection}
          onReturnToText={handleReturnToText}
          onPrev={() => selectHit(activeIndex - 1)}
          onNext={() => selectHit(activeIndex + 1)}
          onCopyHit={(hit) => void handleCopyHit(hit)}
        />
        <main className="reader-column">
          <Reader
            doc={MANUAL}
            openIds={openIds}
            onToggle={toggleNode}
            query={query}
            activeHitId={jumpedHitId}
          />
        </main>
      </div>

      {mobileListOpen && (
        <div
          className="drawer-backdrop"
          onClick={() => setMobileListOpen(false)}
          aria-hidden="true"
        />
      )}

      <MobileDock
        total={hits.length}
        activeIndex={activeIndex}
        onPrev={() => selectHit(activeIndex - 1)}
        onNext={() => selectHit(activeIndex + 1)}
        onOpenList={() => setMobileListOpen(true)}
        onReturnToText={handleReturnToText}
      />

      <Toast message={toast} />
    </div>
  );
}

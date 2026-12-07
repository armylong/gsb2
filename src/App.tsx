import { useCallback, useMemo, useRef, useState } from 'react';
import type { CardData, SortKey } from './types';
import { CATEGORIES, generateCards } from './data/generateCards';
import { Gallery } from './components/Gallery';
import { Toolbar } from './components/Toolbar';
import { SummaryPanel } from './components/SummaryPanel';
import { ExportModal, type ExportPayload } from './components/ExportModal';
import { DemoGuide } from './components/DemoGuide';
import { Toast } from './components/Toast';
import { rangeIds } from './lib/selection';

const ALL_CARDS = generateCards();

export default function App() {
  const [enabledCategories, setEnabledCategories] = useState<Set<string>>(
    () => new Set(CATEGORIES.map((c) => c.id)),
  );
  const [sortKey, setSortKey] = useState<SortKey>('default');
  // 全局已选：只存卡片身份（id），与当前顺序、列数、是否可见都无关
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [anchorId, setAnchorId] = useState<number | null>(null);
  const [viewRevision, setViewRevision] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [exportPayload, setExportPayload] = useState<ExportPayload | null>(null);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // ---- 过滤 + 排序：纯派生，已选集合不参与 ----
  const visibleCards = useMemo(() => {
    const filtered = ALL_CARDS.filter((c) => enabledCategories.has(c.category));
    const sorted = [...filtered];
    if (sortKey === 'title') {
      sorted.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
    } else if (sortKey === 'height') {
      sorted.sort((a, b) => b.innerHeight - a.innerHeight || a.id - b.id);
    }
    return sorted;
  }, [enabledCategories, sortKey]);

  const visibleIdSet = useMemo(() => new Set(visibleCards.map((c) => c.id)), [visibleCards]);

  const visibleSelectedCount = useMemo(
    () => [...selectedIds].filter((id) => visibleIdSet.has(id)).length,
    [selectedIds, visibleIdSet],
  );
  const hiddenSelectedCount = selectedIds.size - visibleSelectedCount;

  const toggleCategory = (id: string) => {
    setEnabledCategories((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setViewRevision((v) => v + 1);
  };

  const allCategories = () => {
    setEnabledCategories(new Set(CATEGORIES.map((c) => c.id)));
    setViewRevision((v) => v + 1);
  };

  const changeSort = (key: SortKey) => {
    setSortKey(key);
    setViewRevision((v) => v + 1);
  };

  const commitSelection = useCallback((next: Set<number>) => {
    setSelectedIds(next);
  }, []);

  const toggleOne = useCallback((id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // Shift 连选：按当前可见顺序取区间，区间里包含暂时没渲染（虚拟滚动外）的卡
  const rangeSelect = useCallback(
    (fromId: number, toId: number, additive: boolean) => {
      const order = visibleCards.map((c) => c.id);
      const ids = rangeIds(order, fromId, toId);
      setSelectedIds((prev) => {
        const next = additive ? new Set(prev) : new Set<number>();
        for (const id of ids) next.add(id);
        return next;
      });
    },
    [visibleCards],
  );

  const selectAllVisible = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const c of visibleCards) next.add(c.id);
      return next;
    });
    notify(`已选上当前可见的 ${visibleCards.length} 张（隐藏的已选仍保留）`);
  }, [visibleCards, notify]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setAnchorId(null);
  }, []);

  const buildPayload = (scope: 'visible' | 'all'): ExportPayload => {
    const inScope =
      scope === 'visible'
        ? ALL_CARDS.filter((c) => selectedIds.has(c.id) && visibleIdSet.has(c.id))
        : ALL_CARDS.filter((c) => selectedIds.has(c.id));
    return {
      scope,
      exportedAt: new Date().toISOString(),
      count: inScope.length,
      hiddenCount: scope === 'visible' ? hiddenSelectedCount : 0,
      cards: inScope.map((c: CardData) => ({ id: c.id, category: c.category, title: c.title })),
    };
  };

  const resetDemo = () => {
    setSelectedIds(new Set());
    setAnchorId(null);
    setEnabledCategories(new Set(CATEGORIES.map((c) => c.id)));
    setSortKey('default');
    setViewRevision((v) => v + 1);
    setExportPayload(null);
    notify('演示已重置：选择清空、筛选恢复、排序回到默认');
  };

  return (
    <div className="app">
      <header className="app__head">
        <h1>内部图册 · 虚拟滚动框选样例</h1>
        <p className="app__sub">
          {ALL_CARDS.length} 张程序化生成卡片 · 仅渲染视口附近 · 选择按卡片 id 持久保留
        </p>
      </header>

      <DemoGuide />

      <Toolbar
        enabledCategories={enabledCategories}
        onToggleCategory={toggleCategory}
        onAllCategories={allCategories}
        sortKey={sortKey}
        onSortChange={changeSort}
        total={ALL_CARDS.length}
        visibleCount={visibleCards.length}
      />

      <div className="app__body">
        <Gallery
          cards={ALL_CARDS}
          visibleCards={visibleCards}
          selectedIds={selectedIds}
          onCommitSelection={commitSelection}
          onToggleOne={toggleOne}
          onRangeSelect={rangeSelect}
          onSelectAllVisible={selectAllVisible}
          onClear={clearSelection}
          anchorId={anchorId}
          setAnchorId={setAnchorId}
          viewRevision={viewRevision}
          onNotify={notify}
        />
        <SummaryPanel
          totalSelected={selectedIds.size}
          visibleSelected={visibleSelectedCount}
          hiddenSelected={hiddenSelectedCount}
          onExportVisible={() => setExportPayload(buildPayload('visible'))}
          onExportAll={() => setExportPayload(buildPayload('all'))}
          onSelectAllVisible={selectAllVisible}
          onClear={clearSelection}
          onResetDemo={resetDemo}
        />
      </div>

      {exportPayload && <ExportModal payload={exportPayload} onClose={() => setExportPayload(null)} />}
      <Toast message={toast} />
    </div>
  );
}

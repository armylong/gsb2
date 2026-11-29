import { useCallback, useMemo, useState } from 'react';
import type { CardId, DraftState, OccurrenceKey, SavedBundle, UndoRecord } from '../core/types';
import { getTextbook, indexTextbook } from '../core/data';
import {
  clearChapter,
  clearSection,
  cloneDraft,
  excludeCard,
  compareDraftResults,
  createEmptyDraft,
  evaluateDraft,
  excludeSection,
  findStaleKeys,
  retentionRules,
  searchIndexed,
  selectChapter,
  selectSearchMatches,
  selectSection,
  clearSearchMatches,
  restoreSection,
  toggleOccurrence,
} from '../core/selection';
import type { CompareRow } from '../core/selection';
import { buildExportMarkdown } from '../core/format';
import { clearStoredBundle, loadBundle, saveBundle } from '../core/storage';
import { ChapterTree } from './ChapterTree';
import { MaterialList } from './MaterialList';
import { SourceDrawer } from './SourceDrawer';
import { ComparePanel } from './ComparePanel';
import { DemoGuide } from './DemoGuide';
import { ExportPanel } from './ExportPanel';
import { HelpIcon, SearchIcon, UndoIcon, XIcon } from './icons';
import type { DraftId } from './DraftSwitcher';
import { DraftSwitcher } from './DraftSwitcher';

interface DraftBucket {
  name: string;
  state: DraftState;
  undo: UndoRecord[];
}

const MAX_UNDO = 30;

function bucketFromState(name: string, state: DraftState): DraftBucket {
  return { name, state, undo: [] };
}

const INITIAL_BUCKETS: Record<DraftId, DraftBucket> = {
  A: bucketFromState('草稿 A · 整章 + 排除一节', createEmptyDraft()),
  B: bucketFromState('草稿 B · 地球课精选', createEmptyDraft()),
};

export interface AppProps {
  /** Test hook: replace localStorage when running outside a browser. */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

export function App({ storage }: AppProps) {
  const [version, setVersion] = useState<1 | 2>(2);
  const textbookView = useMemo(() => indexTextbook(getTextbook(version)), [version]);

  const [buckets, setBuckets] = useState<Record<DraftId, DraftBucket>>(INITIAL_BUCKETS);
  const [activeDraft, setActiveDraft] = useState<DraftId>('A');
  const [query, setQuery] = useState('');
  const [searchMode, setSearchMode] = useState<'preview' | 'apply'>('preview');
  const [expandedChapters, setExpandedChapters] = useState<Record<string, boolean>>({
    'weather/w-1': true,
    'earth/e-3': true,
  });
  const [drawerCardId, setDrawerCardId] = useState<CardId | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'warn' } | null>(null);
  const [savedInfo, setSavedInfo] = useState<SavedBundle | null>(() => {
    try {
      return loadBundle(storage ?? localStorage);
    } catch {
      return null;
    }
  });

  const store = storage ?? localStorage;
  const draftState = buckets[activeDraft].state;

  const effective = useMemo(() => evaluateDraft(textbookView, draftState), [textbookView, draftState]);
  const compareA = useMemo(
    () => evaluateDraft(textbookView, buckets.A.state),
    [textbookView, buckets.A.state],
  );
  const compareB = useMemo(
    () => evaluateDraft(textbookView, buckets.B.state),
    [textbookView, buckets.B.state],
  );
  const compareRows = useMemo(() => compareDraftResults(compareA, compareB), [compareA, compareB]);
  const rules = useMemo(() => retentionRules(textbookView, draftState), [textbookView, draftState]);
  const search = useMemo(() => searchIndexed(textbookView, draftState, query), [textbookView, draftState, query]);
  const staleKeys = useMemo(() => findStaleKeys(textbookView, draftState), [textbookView, draftState]);

  const flash = useCallback((text: string, tone: 'ok' | 'warn' = 'ok') => {
    setToast({ text, tone });
    window.setTimeout(() => setToast((current) => (current?.text === text ? null : current)), 4200);
  }, []);

  /** All draft mutations funnel through here so undo and history stay in sync. */
  const mutate = useCallback(
    (label: string, next: DraftState) => {
      setBuckets((current) => {
        const bucket = current[activeDraft];
        return {
          ...current,
          [activeDraft]: {
            ...bucket,
            state: next,
            undo: [...bucket.undo, { label, state: cloneDraft(bucket.state), at: Date.now() }].slice(-MAX_UNDO),
          },
        };
      });
    },
    [activeDraft],
  );

  const undo = useCallback(() => {
    setBuckets((current) => {
      const bucket = current[activeDraft];
      const last = bucket.undo[bucket.undo.length - 1];
      if (!last) return current;
      return {
        ...current,
        [activeDraft]: { ...bucket, state: last.state, undo: bucket.undo.slice(0, -1) },
      };
    });
    setToast(null);
  }, [activeDraft]);

  const undoEntry = buckets[activeDraft].undo[buckets[activeDraft].undo.length - 1];

  const actions = {
    selectChapter: (chapterKey: string) => mutate('勾选整章', selectChapter(draftState, textbookView, chapterKey)),
    clearChapter: (chapterKey: string) => mutate('清空本章', clearChapter(draftState, textbookView, chapterKey)),
    selectSection: (sectionKey: string) =>
      mutate('勾选整节', selectSection(draftState, textbookView, sectionKey)),
    excludeSection: (sectionKey: string) =>
      mutate('整节排除', excludeSection(draftState, textbookView, sectionKey)),
    restoreSection: (sectionKey: string) => {
      mutate('取消整节排除', restoreSection(draftState, textbookView, sectionKey));
      if (draftState.sectionExclusions[sectionKey]) flash('已取消整节排除；本章仍是整章跟随，新卡会跟发');
    },
    clearSection: (sectionKey: string) => mutate('清空本节', clearSection(draftState, textbookView, sectionKey)),
    toggleOccurrence: (key: OccurrenceKey) =>
      mutate('切换引用位置', toggleOccurrence(draftState, textbookView, key)),
    removeCard: (cardId: CardId) => {
      mutate('从清单移除整张图', excludeCard(draftState, textbookView, cardId));
      flash('已把这张图从所有引用位置移除，可撤回');
    },
    toggleChapterExpand: (chapterKey: string) =>
      setExpandedChapters((current) => ({ ...current, [chapterKey]: !current[chapterKey] })),
    openCard: (cardId: CardId) => setDrawerCardId(cardId),
    setDraft: (draft: DraftId) => {
      setActiveDraft(draft);
      setDrawerCardId(null);
    },
    renameDraft: (draft: DraftId, name: string) =>
      setBuckets((current) => ({ ...current, [draft]: { ...current[draft], name } })),
  };

  const save = () => {
    const bundle = saveBundle(
      {
        textbookVersion: version,
        activeDraft,
        drafts: {
          A: { name: buckets.A.name, state: buckets.A.state },
          B: { name: buckets.B.name, state: buckets.B.state },
        },
      },
      store,
    );
    setSavedInfo(bundle);
    flash('已保存到本机浏览器；刷新页面可继续编辑');
  };

  const reopen = () => {
    const bundle = loadBundle(store);
    if (!bundle) {
      flash('还没有保存过的草稿', 'warn');
      return;
    }
    setVersion(bundle.textbookVersion as 1 | 2);
    setBuckets({
      A: bucketFromState(bundle.drafts.A.name, bundle.drafts.A.state),
      B: bucketFromState(bundle.drafts.B.name, bundle.drafts.B.state),
    });
    setActiveDraft(bundle.activeDraft);
    setSavedInfo(bundle);
    setDrawerCardId(null);
    flash('已重新打开保存的草稿');
  };

  const clearSaved = () => {
    clearStoredBundle(store);
    setSavedInfo(null);
    flash('已清除本机保存的草稿', 'warn');
  };

  const exportMarkdown = buildExportMarkdown(textbookView, draftState, {
    draftName: buckets[activeDraft].name,
    version,
    staleCount: staleKeys.length,
  });

  const download = () => {
    const blob = new Blob([exportMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `发送清单-${buckets[activeDraft].name.replace(/[^\w一-龥-]+/g, '_')}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
    flash('已导出发送清单 .md');
  };

  const drawerCard = drawerCardId ? effective.cards.find((card) => card.card.id === drawerCardId) : undefined;
  const drawerCompare = useMemo(() => {
    if (!drawerCardId) return null;
    const a = compareA.cards.find((card) => card.card.id === drawerCardId);
    const b = compareB.cards.find((card) => card.card.id === drawerCardId);
    return { a, b };
  }, [drawerCardId, compareA, compareB]);

  const openCompareCard = (row: CompareRow) => {
    // The source drawer shows both drafts' verdicts, so the compare panel can
    // step aside instead of stacking another layer on top of it.
    setCompareOpen(false);
    setDrawerCardId(row.card.id);
  };

  return (
    <div className="app-shell">
      <header className="masthead">
        <div className="masthead-title">
          <span className="brand-mark" aria-hidden>
            材
          </span>
          <div>
            <h1>科学课材料选择台</h1>
            <p>两张课表共用一套卡片：勾一章看到真正会发的图，共享图只算一次。</p>
          </div>
        </div>
        <div className="masthead-side">
          <DraftSwitcher
            active={activeDraft}
            buckets={{ A: buckets.A.name, B: buckets.B.name }}
            onSwitch={actions.setDraft}
            onRename={actions.renameDraft}
            counts={{ A: compareA.includedCardCount, B: compareB.includedCardCount }}
          />
          <div className="version-switch" role="group" aria-label="课本版本">
            <span className="version-label">课本</span>
            <button
              type="button"
              className={`seg ${version === 1 ? 'seg-on' : ''}`}
              onClick={() => setVersion(1)}
              title="原始课本"
            >
              v1 原始
            </button>
            <button
              type="button"
              className={`seg ${version === 2 ? 'seg-on' : ''}`}
              onClick={() => setVersion(2)}
              title="含追加卡片与小节"
            >
              v2 追加版
            </button>
          </div>
        </div>
      </header>

      <div className="toolbar">
        <div className="search-box">
          <SearchIcon />
          <input
            type="search"
            value={query}
            placeholder="搜索卡片名、说明、类型，或小节名……"
            aria-label="搜索材料"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button type="button" className="search-clear" aria-label="清空搜索" onClick={() => setQuery('')}>
              <XIcon />
            </button>
          )}
        </div>
        <div className="search-mode" role="group" aria-label="搜索时如何处理已选">
          <button
            type="button"
            className={`seg ${searchMode === 'preview' ? 'seg-on' : ''}`}
            onClick={() => setSearchMode('preview')}
          >
            保留全部选择
          </button>
          <button
            type="button"
            className={`seg ${searchMode === 'apply' ? 'seg-on' : ''}`}
            onClick={() => setSearchMode('apply')}
          >
            只对搜索结果批量操作
          </button>
        </div>
        {query && searchMode === 'apply' && (
          <div className="search-summary">
            <span>
              命中 <b>{search.matchedCardIds.size}</b> 张 / <b>{search.matchedOccurrenceKeys.size}</b> 处
            </span>
            <span className="search-hidden">
              看不到但仍会发：<b>{search.hiddenSelectedCount}</b> 处
            </span>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                const keys = [...search.matchedOccurrenceKeys];
                mutate(`搜索「${search.query}」批量勾选（仅搜索结果）`, selectSearchMatches(draftState, keys, search.query, 'search'));
                flash(`已把命中的 ${new Set(keys.map((k) => textbookView.occurrencesByKey[k].cardId)).size} 张图加入清单；这是固定清单，以后新增的卡不会跟发`);
              }}
            >
              勾选这些
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-warn"
              onClick={() => {
                const keys = [...search.matchedOccurrenceKeys];
                mutate(
                  `搜索「${search.query}」批量取消（仅搜索结果）`,
                  clearSearchMatches(draftState, keys, textbookView),
                );
                flash('只取消了搜索命中的引用位置，搜索之外的选择保持不变', 'warn');
              }}
            >
              取消这些
            </button>
          </div>
        )}
        <div className="toolbar-right">
          <button type="button" className="btn btn-ghost" onClick={() => setGuideOpen(true)}>
            <HelpIcon /> 演示脚本
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => setCompareOpen(true)}>
            对比 A / B
            <span className="pill">{compareRows.filter((r) => r.sourceChanged || r.onlyIn).length}</span>
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={undo}
            disabled={!undoEntry}
            title={undoEntry ? `撤回：${undoEntry.label}` : '没有可撤回的操作'}
          >
            <UndoIcon />
            撤回
            {undoEntry && <span className="undo-label">{undoEntry.label}</span>}
          </button>
          <span className="undo-depth">
            {buckets[activeDraft].undo.length > 0
              ? `${activeDraft} 可撤 ${buckets[activeDraft].undo.length} 步`
              : '暂无可撤回'}
          </span>
        </div>
      </div>

      {(toast || savedInfo) && (
        <div className="status-strip">
          {toast && <span className={`toast toast-${toast.tone}`}>{toast.text}</span>}
          {savedInfo && (
            <span className="saved-note">
              本机已保存 {new Date(savedInfo.savedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
              <button type="button" onClick={reopen}>重新打开</button>
              <button type="button" onClick={clearSaved}>清除</button>
            </span>
          )}
        </div>
      )}

      <main className="workspace">
        <section className="tree-column" aria-label="课程章节">
          <div className="column-head">
            <h2>选材料 · 两门课</h2>
            <span className="column-sub">
              勾章、排节；<b>{textbookView.occurrences.length}</b> 处引用 → <b>{textbookView.occurrencesByCard && Object.keys(textbookView.occurrencesByCard).length}</b> 张唯一卡片
            </span>
          </div>
          <ChapterTree
            courses={effective.courses}
            search={search}
            searchMode={searchMode}
            expanded={expandedChapters}
            draft={draftState}
            cards={textbookView.textbook.cards}
            onToggleChapter={actions.selectChapter}
            onClearChapter={actions.clearChapter}
            onSelectSection={actions.selectSection}
            onExcludeSection={actions.excludeSection}
            onRestoreSection={actions.restoreSection}
            onClearSection={actions.clearSection}
            onToggleOccurrence={actions.toggleOccurrence}
            onToggleExpand={actions.toggleChapterExpand}
            onOpenCard={actions.openCard}
          />
          <div className="tree-legend">
            <span className="legend-item"><i className="legend-box legend-checked" />整章已选</span>
            <span className="legend-item"><i className="legend-box legend-indet" />本分支部分选中</span>
            <span className="legend-item"><i className="legend-box legend-excluded" />整节排除</span>
          </div>
        </section>

        <section className="list-column" aria-label="要发送的图">
          <MaterialList
            cards={effective.includedCards}
            indexed={textbookView}
            draft={draftState}
            draftName={buckets[activeDraft].name}
            onOpenCard={actions.openCard}
            onRemoveCard={actions.removeCard}
          />
          <ExportPanel
            rules={rules}
            includedCount={effective.includedCardCount}
            selectedOccurrences={effective.selectedOccurrenceCount}
            excludedOccurrences={effective.excludedOccurrenceCount}
            staleCount={staleKeys.length}
            markdown={exportMarkdown}
            draftName={buckets[activeDraft].name}
            version={version}
            onSave={save}
            onReopen={reopen}
            onDownload={download}
            savedAt={savedInfo?.savedAt ?? null}
          />
        </section>
      </main>

      {drawerCard && (
        <SourceDrawer
          card={drawerCard}
          compare={drawerCompare}
          draft={draftState}
          onToggleOccurrence={actions.toggleOccurrence}
          onClose={() => setDrawerCardId(null)}
        />
      )}

      {guideOpen && <DemoGuide onClose={() => setGuideOpen(false)} />}

      {compareOpen && (
        <ComparePanel
          rows={compareRows}
          aName={buckets.A.name}
          bName={buckets.B.name}
          aCount={compareA.includedCardCount}
          bCount={compareB.includedCardCount}
          onOpenCard={openCompareCard}
          onClose={() => setCompareOpen(false)}
        />
      )}

      <footer className="foot">
        <span>全部章节与卡片为演示假数据 · 选择只保存在这台机器</span>
        <span className="foot-hint">
          <HelpIcon /> 勾整章会跟随以后追加的新卡；只勾一批搜索命中则固定当时那几张。
          <button type="button" className="btn-link" onClick={() => setGuideOpen(true)}>
            六步演示
          </button>
        </span>
      </footer>
    </div>
  );
}

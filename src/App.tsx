import { useCallback, useEffect, useMemo } from 'react';
import { AppProvider, useApp, type TabId } from './state/AppState';
import { ShelfView } from './components/ShelfView';
import { RulePanel } from './components/RulePanel';
import { PendingPanel, useCurrentHighlight } from './components/PendingPanel';
import { BoundaryPanel } from './components/BoundaryPanel';
import { CheckPanel } from './components/CheckPanel';
import { samples } from './model/samples';

const TABS: { id: TabId; label: string }[] = [
  { id: 'rules', label: '编号规则' },
  { id: 'pending', label: '待归位' },
  { id: 'boundary', label: '分界调整' },
  { id: 'check', label: '走查修正' },
];

function Shell() {
  const { state, dispatch } = useApp();
  const sample = state.sample;
  const highlight = useCurrentHighlight();

  /** 书架物理顺序（自上而下、自左而右），键盘走查就走这条序列 */
  const walkOrder = useMemo(() => {
    const ids: string[] = [];
    for (const layer of sample.layers) ids.push(...(sample.placement[layer.id] ?? []));
    return ids;
  }, [sample]);

  const moveSelection = useCallback(
    (delta: 1 | -1) => {
      if (walkOrder.length === 0) return;
      const cur = state.selectedBookId;
      const idx = cur ? walkOrder.indexOf(cur) : -1;
      let nextIdx: number;
      if (idx === -1) nextIdx = delta === 1 ? 0 : walkOrder.length - 1;
      else nextIdx = (idx + delta + walkOrder.length) % walkOrder.length;
      dispatch({ type: 'SELECT_BOOK', id: walkOrder[nextIdx] });
    },
    [walkOrder, state.selectedBookId, dispatch],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);
      if (typing) return;

      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        moveSelection(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        moveSelection(-1);
      } else if (e.key === 'Escape') {
        // 从当前书架位置跳回待归位列表
        dispatch({ type: 'SET_TAB', tab: 'pending' });
        dispatch({ type: 'SELECT_BOOK', id: null });
      } else if ((e.key === 'z' || e.key === 'Z') && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        dispatch({ type: 'UNDO' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moveSelection, dispatch]);

  const selectedBook = state.selectedBookId
    ? sample.books.find((b) => b.id === state.selectedBookId)
    : null;

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1>本地上架走查</h1>
          <p className="subtitle">假书名、书架号与短编号规则全部内置，无需联网或后端。</p>
        </div>
        <div className="header-controls">
          <label htmlFor="sample-select">样例</label>
          <select
            id="sample-select"
            value={state.sample.id}
            onChange={(e) => dispatch({ type: 'SWITCH_SAMPLE', sampleId: e.target.value })}
          >
            {samples.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="ghost-button"
            onClick={() => dispatch({ type: 'RESET_SAMPLE' })}
          >
            还原样例
          </button>
        </div>
      </header>

      <p className="sample-desc">{sample.description}</p>
      {state.notice && <div className="notice-bar">{state.notice}</div>}

      <div className="layout">
        <main className="layout-main">
          <ShelfView highlight={highlight} />
          <div className="keyboard-hint">
            <kbd>←</kbd>/<kbd>→</kbd> 走前一本、后一本（物理顺序）　<kbd>Esc</kbd> 跳回待归位列表
            <kbd>⌘Z</kbd> 撤回一批
            {selectedBook && (
              <span className="current-selection">
                　当前选中：《{selectedBook.title}》（稳定 ID {selectedBook.id}）
              </span>
            )}
          </div>
        </main>

        <aside className="layout-side">
          <nav className="tab-nav" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={state.tab === t.id}
                className={state.tab === t.id ? 'tab is-active' : 'tab'}
                onClick={() => dispatch({ type: 'SET_TAB', tab: t.id })}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <div className="tab-body">
            {state.tab === 'rules' && <RulePanel />}
            {state.tab === 'pending' && <PendingPanel />}
            {state.tab === 'boundary' && <BoundaryPanel />}
            {state.tab === 'check' && <CheckPanel />}
          </div>
        </aside>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}

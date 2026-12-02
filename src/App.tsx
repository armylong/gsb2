import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  moveSelection,
  nextEditableSelection,
  planPaste,
  jumpGroup,
  locateRowPage,
  resolveSelection,
  visibleRows,
  validateEditableValue,
  batchCode,
  type PastePlan,
} from './model';
import { createState, DRAFT_KEY, parseDraft, reducer, toDraft } from './store';
import { COLUMNS, type ColumnKey, type CorrectionInput, type SortKey } from './types';
import { SheetGrid, type EditMode, type EditingCell } from './components/SheetGrid';
import { Toolbar } from './components/Toolbar';
import { PasteDialog } from './components/PasteDialog';
import { CorrectionDialog } from './components/CorrectionDialog';
import { ReviewPanel } from './components/ReviewPanel';
import { useDraft } from './hooks/useDraft';
import { ShortcutHelp } from './components/ShortcutHelp';
import { DEMO_PASTE } from './demo';
import { DemoPanel, type DemoAction } from './components/DemoPanel';

const FIRST_TEMPLATE = 'T-2603';
const EDITABLE: ColumnKey[] = ['paper', 'spec', 'color', 'qty', 'remark'];

export function App() {
  const [state, dispatch] = useReducer(reducer, FIRST_TEMPLATE, createState);
  const [editing, setEditing] = useState<EditingCell | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteSeed, setPasteSeed] = useState('');
  const [correctionBatch, setCorrectionBatch] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draft = useDraft({ state, dispatch });

  const rows = useMemo(
    () => visibleRows(state.sheet, state.template),
    [state.sheet, state.template],
  );
  const selection = resolveSelection(state.sheet, state.template);

  const focusGrid = useCallback(() => containerRef.current?.focus(), []);
  const focusSelectedCell = useCallback(() => {
    if (!selection) return;
    document
      .querySelector<HTMLInputElement>(
        `#cell-${selection.rowId}-${selection.column} .cell-input`,
      )
      ?.focus();
  }, [selection]);

  const scrollSelectionIntoView = useCallback((rowId: string) => {
    document
      .getElementById(`row-${rowId}`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, []);

  const focusCellInput = useCallback((rowId: string, column: ColumnKey) => {
    document
      .querySelector<HTMLInputElement>(`#cell-${rowId}-${column} .cell-input`)
      ?.focus();
  }, []);

  const select = useCallback(
    (rowId: string, column: ColumnKey) => {
      dispatch({ type: 'set-selection', selection: { rowId, column } });
      window.setTimeout(() => {
        scrollSelectionIntoView(rowId);
        focusCellInput(rowId, column);
      }, 0);
    },
    [focusCellInput, scrollSelectionIntoView],
  );

  const beginEdit = useCallback(
    (rowId: string, column: ColumnKey, mode: EditMode = 'prefill', initial = '') => {
      if (!EDITABLE.includes(column)) return;
      dispatch({ type: 'set-selection', selection: { rowId, column } });
      setEditing({ rowId, column, initial, mode });
    },
    [],
  );

  const commitEdit = useCallback(
    (
      rowId: string,
      column: ColumnKey,
      raw: string,
      move: 'down' | 'right' | 'left' | 'up' | null,
    ) => {
      if (!EDITABLE.includes(column)) {
        setEditing(null);
        return;
      }
      const validation = validateEditableValue(
        column as 'paper' | 'spec' | 'color' | 'qty' | 'remark',
        raw,
      );
      if (!validation.ok) {
        setEditing({ rowId, column, initial: raw, mode: 'prefill', error: validation.reason });
        return;
      }
      setEditing(null);
      dispatch({ type: 'edit-cell', rowId, column, raw });
      if (!move) return;
      if (move === 'left' || move === 'right') {
        const target = nextEditableSelection(
          state.sheet,
          state.template,
          { rowId, column },
          move === 'right' ? 1 : -1,
        );
        if (target) select(target.rowId, target.column);
        return;
      }
      const next = moveSelection(state.sheet, state.template, move);
      if (next) select(next.rowId, next.column);
    },
    [select, state.sheet, state.template],
  );

  const applyPaste = useCallback((plan: PastePlan) => {
    dispatch({ type: 'apply-paste', plan });
    setPasteOpen(false);
    setPasteSeed('');
  }, []);

  const openPaste = useCallback((seed = '') => {
    setPasteSeed(seed);
    setPasteOpen(true);
  }, []);

  const jumpToRow = useCallback(
    (rowId: string) => {
      const location = locateRowPage(state.sheet, state.template, rowId);
      if (!location) return;
      dispatch({ type: 'go-page', page: location.page });
      dispatch({
        type: 'set-selection',
        selection: { rowId, column: state.sheet.selection?.column ?? 'paper' },
      });
      window.setTimeout(() => scrollSelectionIntoView(rowId), 0);
    },
    [scrollSelectionIntoView, state.sheet, state.template],
  );

  const locateLine = useCallback(
    (lineNo: number, column: ColumnKey = 'paper') => {
      dispatch({ type: 'locate-line', lineNo, column });
      const row = state.sheet.rows.find((item) => item.lineNo === lineNo);
      if (row) window.setTimeout(() => scrollSelectionIntoView(row.id), 0);
    },
    [scrollSelectionIntoView, state.sheet.rows],
  );

  const handleDemoAction = useCallback(
    (action: DemoAction) => {
      if (action.kind === 'goto-paste') {
        locateLine(action.lineNo, 'paper');
        const rowId = state.sheet.rows.find((item) => item.lineNo === action.lineNo)?.id ?? null;
        if (!rowId) return;
        // 定位会清空排序和筛选；预览也按清空后的视图计算，落点与界面一致。
        const resetSheet = {
          ...state.sheet,
          sort: 'sheet' as const,
          filter: { batchId: 'all' as const, text: '', onlyCorrected: false, onlyNegative: false },
          page: 1,
        };
        const plan = planPaste(resetSheet, state.template, action.text, {
          rowId,
          column: 'paper',
        });
        if (action.autoApply && plan.ok) {
          applyPaste(plan);
        } else {
          openPaste(action.text);
        }
        return;
      }
      if (action.kind === 'batch-corrections') {
        dispatch({
          type: 'add-corrections',
          inputs: [
            {
              batchId: 'B-B',
              source: '夜班交接口头通知 03-11',
              qtyDelta: -1500,
              overrides: {},
            },
            {
              batchId: 'B-E',
              source: '采购换纸单 CG-208',
              qtyDelta: 2000,
              overrides: { paper: '铜版纸 128g' },
            },
          ],
        });
        return;
      }
      if (action.kind === 'swap-batches') {
        dispatch({ type: 'swap-batches', lineA: 3, lineB: 30 });
        dispatch({ type: 'locate-line', lineNo: 3 });
        return;
      }
      if (action.kind === 'undo') {
        dispatch({ type: 'undo' });
        return;
      }
      dispatch({ type: 'reset' });
    },
    [applyPaste, locateLine, openPaste, state],
  );

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('[role="dialog"]')) return;
    if (pasteOpen || correctionBatch) return;
    const isCellInput = target?.classList.contains('cell-input') ?? false;
    const inTextField =
      !isCellInput && target?.closest('input, textarea, select, [contenteditable="true"]') != null;
    const needsMeta = event.metaKey || event.ctrlKey;
    // 文本框里保留系统快捷键；按钮/链接上仍响应撤销等组合键。
    if (inTextField && !needsMeta) return;
    // 编辑态的方向键留给文本光标；Enter/Tab/Esc 由单元格自己处理。
    if (editing) return;
    const meta = event.metaKey || event.ctrlKey;

    if (meta && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      dispatch({ type: event.shiftKey ? 'redo' : 'undo' });
      return;
    }
    if (meta && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      dispatch({ type: 'redo' });
      return;
    }
    if (meta && (event.key.toLowerCase() === 'v' || event.key.toLowerCase() === 'k')) {
      event.preventDefault();
      openPaste();
      return;
    }
    if (!selection) return;

    if (event.key === 'F2' || event.key === 'Enter') {
      event.preventDefault();
      if (EDITABLE.includes(selection.column)) {
        beginEdit(selection.rowId, selection.column, 'prefill');
      } else if (event.key === 'Enter') {
        // 只读格直接回车沿列下移，不打断录单节奏。
        const next = moveSelection(
          state.sheet,
          state.template,
          event.shiftKey ? 'up' : 'down',
        );
        if (next) select(next.rowId, next.column);
      }
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      const target = nextEditableSelection(
        state.sheet,
        state.template,
        selection,
        event.shiftKey ? -1 : 1,
      );
      if (target) select(target.rowId, target.column);
      return;
    }
    if (event.key === 'PageDown' || event.key === 'PageUp') {
      event.preventDefault();
      const location = locateRowPage(state.sheet, state.template, selection.rowId);
      if (!location) return;
      const delta = event.key === 'PageDown' ? state.sheet.pageSize : -state.sheet.pageSize;
      const targetIndex = Math.min(Math.max(0, location.index + delta), rows.length - 1);
      const targetRow = rows[targetIndex];
      if (targetRow) select(targetRow.id, selection.column);
      return;
    }
    if (event.key === '[' || event.key === ']') {
      event.preventDefault();
      const next = jumpGroup(state.sheet, state.template, selection, event.key === ']' ? 1 : -1);
      select(next.rowId, next.column);
      return;
    }
    if (event.key === 'Delete' && selection.column === 'remark') {
      event.preventDefault();
      dispatch({ type: 'edit-cell', rowId: selection.rowId, column: 'remark', raw: '' });
      return;
    }
    const movement: Record<string, Parameters<typeof moveSelection>[2]> = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
    };
    if (event.key in movement) {
      event.preventDefault();
      const next = moveSelection(state.sheet, state.template, movement[event.key]);
      if (next) select(next.rowId, next.column);
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const direction =
        event.key === 'Home' ? (meta ? 'sheetStart' : 'home') : meta ? 'sheetEnd' : 'end';
      const next = moveSelection(state.sheet, state.template, direction);
      if (next) select(next.rowId, next.column);
      return;
    }
    // 直接键入由选中格的常驻输入框接管（见 ActiveCellInput），这里只处理只读格。
    if (!EDITABLE.includes(selection.column) && event.key.length === 1 && !meta && !event.altKey) {
      event.preventDefault();
    }
  };

  useEffect(() => {
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onKeyDown]);

  // 弹窗关闭后把焦点还给选中格，键盘录入不中断。
  useEffect(() => {
    if (pasteOpen || correctionBatch || helpOpen) return;
    if (editing) return;
    const active = document.activeElement as HTMLElement | null;
    const inTextField =
      active != null &&
      (active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT');
    if (inTextField) return;
    if (selection) focusCellInput(selection.rowId, selection.column);
    else focusGrid();
  }, [
    pasteOpen,
    correctionBatch,
    helpOpen,
    editing,
    focusGrid,
    focusCellInput,
    selection,
  ]);

  useEffect(() => {
    if (draft.restored) draft.dismissFound();
    // 只处理一次恢复提示
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.restored]);

  const exportDraftFile = useCallback(() => {
    const payload = toDraft(state);
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${state.template.sheetNo}-draft.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    dispatch({
      type: 'draft-notice',
      text: '已导出草稿 JSON，可在另一台机器导入继续录入。',
    });
  }, [state]);

  const importDraftFile = useCallback((text: string) => {
    const parsed = parseDraft(text);
    if (!parsed) {
      dispatch({ type: 'draft-notice', text: '无法识别的草稿文件，请确认是导出的账本 JSON。', kind: 'warn' });
      return;
    }
    dispatch({ type: 'restore-draft', draft: parsed });
  }, []);

  const currentBatchId = selection
    ? state.sheet.rows.find((row) => row.id === selection.rowId)?.batchId ?? null
    : null;

  return (
    <div className="app">
      <header className="app-head">
        <div className="titles">
          <h1>批次交接单录单练习</h1>
          <p>键盘成组录入 · 粘贴预检 · 批次更正 · 撤销与草稿恢复</p>
        </div>
        <div className="head-right">
          <span className="sheet-chip">{state.template.title}</span>
          <button type="button" className="ghost" onClick={() => setHelpOpen((open) => !open)}>
            快捷键
          </button>
        </div>
      </header>

      <Toolbar
        state={state}
        onSort={(sort: SortKey) => dispatch({ type: 'set-sort', sort })}
        onFilter={(patch) => dispatch({ type: 'set-filter', patch })}
        onPage={(page) => dispatch({ type: 'go-page', page })}
        onPageSize={(size) => dispatch({ type: 'set-page-size', pageSize: size })}
        onUndo={() => dispatch({ type: 'undo' })}
        onRedo={() => dispatch({ type: 'redo' })}
        onPaste={() => openPaste()}
        onCorrection={() => currentBatchId && setCorrectionBatch(currentBatchId)}
        onLoadTemplate={(id) => {
          setEditing(null);
          dispatch({ type: 'load-template', templateId: id });
        }}
        onReset={() => {
          if (window.confirm('重置本单会清空当前修改和更正，确定吗？')) {
            dispatch({ type: 'reset' });
            // 重置后把干净单据作为新草稿写入，避免下次打开又恢复旧修改。
            try {
              localStorage.removeItem(DRAFT_KEY);
            } catch {
              // 存储不可用时忽略
            }
          }
        }}
        canUndo={state.past.length > 0}
        canRedo={state.future.length > 0}
        undoLabel={state.past[state.past.length - 1]?.label ?? null}
        redoLabel={state.future[0]?.label ?? null}
        savedAt={draft.savedAt}
        onExportDraft={exportDraftFile}
        onImportDraft={importDraftFile}
      />

      {state.banner && (
        <div className={`banner ${state.banner.kind}`} role="status">
          <span>{state.banner.text}</span>
          <button
            type="button"
            className="ghost tiny"
            onClick={() => dispatch({ type: 'dismiss-banner' })}
          >
            知道了
          </button>
        </div>
      )}

      {helpOpen && <ShortcutHelp onClose={() => setHelpOpen(false)} />}

      <main className="workbench">
        <div className="sheet-column">
          <div
            className="sheet-panel"
            ref={containerRef}
            aria-label="交接单表格区域，可用方向键移动"
          >
            <SheetGrid
              sheet={state.sheet}
              template={state.template}
              editing={editing}
              onSelect={(rowId, column) => {
                if (editing && (editing.rowId !== rowId || editing.column !== column)) {
                  setEditing(null);
                }
                select(rowId, column);
              }}
              onBeginEdit={(rowId, column, mode, initial) => beginEdit(rowId, column, mode, initial)}
              onCommitEdit={commitEdit}
              onCancelEdit={() => {
                setEditing(null);
                focusSelectedCell();
              }}
              onOpenCorrection={(batchId) => setCorrectionBatch(batchId)}
            />
            <div className="sheet-foot">
              <span>
                方向键移动 · Tab 下一可录格 · 直接键入改值 · Enter 下移 · [ ] 跳批次 ·
                PageUp/PageDown 翻页
              </span>
              <span>点击批次分组条可登记更正；错行批次整段标红。</span>
            </div>
          </div>

          <DemoPanel
            state={state}
            onAction={handleDemoAction}
            onSort={(sort) => dispatch({ type: 'set-sort', sort })}
          />
        </div>

        <ReviewPanel
          state={state}
          onRemoveCorrection={(id) => dispatch({ type: 'remove-correction', id })}
          onOpenCorrection={(batchId) => setCorrectionBatch(batchId)}
          onLocateRow={jumpToRow}
        />
      </main>

      <PasteDialog
        open={pasteOpen}
        sheet={state.sheet}
        template={state.template}
        anchor={selection}
        sample={DEMO_PASTE}
        initialText={pasteSeed}
        onClose={() => {
          setPasteOpen(false);
          setPasteSeed('');
        }}
        onApply={(text) => {
          const plan = planPaste(state.sheet, state.template, text, selection);
          if (plan.ok) applyPaste(plan);
        }}
        onLocate={(rowId) => jumpToRow(rowId)}
      />

      <CorrectionDialog
        open={correctionBatch !== null}
        sheet={state.sheet}
        template={state.template}
        batchId={correctionBatch ?? ''}
        onClose={() => setCorrectionBatch(null)}
        onSubmit={(input: CorrectionInput) => {
          dispatch({ type: 'add-correction', input });
          setCorrectionBatch(null);
        }}
      />

      <footer className="app-foot">
        <span>
          练习数据全部为假数据，保存在浏览器本地（{DRAFT_KEY}）
          {draft.savedAt
            ? ` · 最近保存 ${new Date(draft.savedAt).toLocaleTimeString('zh-CN')}`
            : ''}
        </span>
        <span>
          {currentBatchId
            ? `当前批次 ${batchCode(state.template, currentBatchId)}`
            : '未选中批次'}
          {selection
            ? ` · 选中 ${
                COLUMNS.find((column) => column.key === selection.column)?.label ?? selection.column
              }`
            : ''}
        </span>
      </footer>
    </div>
  );
}

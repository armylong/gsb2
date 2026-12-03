import { useCallback, useMemo, useReducer, useState } from 'react';
import { TableGrid, describeRect } from './components/TableGrid';
import { PreviewPanel } from './components/PreviewPanel';
import { SidePanel } from './components/SidePanel';
import { blockToDelimitedText } from './model/clipboard';
import { settleRectToMerges } from './model/gridOps';
import { buildCopyPayload, initialSession, previewPlan, reducer, selectionRect, type DemoKind } from './model/session';
import type { TableId } from './model/types';

export function App() {
  const [state, dispatch] = useReducer(reducer, undefined, initialSession);
  const [activeTable, setActiveTable] = useState<TableId>('source');
  const [textDraft, setTextDraft] = useState('');

  const plan = useMemo(() => previewPlan(state), [state]);
  const selRectSource = selectionRect(state, 'source');
  const selRectDest = selectionRect(state, 'dest');
  const actualSourceRect = settleRectToMerges(state.tables.source.grid, selRectSource);

  const commit = () => dispatch({ type: 'COMMIT_PREVIEW' });
  const cancel = () => dispatch({ type: 'CANCEL_PREVIEW' });

  const copyFrom = (table: TableId) => {
    const tableState = state.tables[table];
    const result = buildCopyPayload(tableState.grid, tableState.selection);
    const text = blockToDelimitedText(result.payload.block);
    void writeSystemClipboard(text);
    dispatch({ type: 'SET_CLIPBOARD', payload: result.payload, notice: { tone: 'ok', text: result.payload.label } });
    setActiveTable(table);
  };

  const openPreview = (table: TableId) => {
    setActiveTable(table);
    const rect = selectionRect(state, table);
    dispatch({ type: 'OPEN_PREVIEW', table, request: { start: { r: rect.r, c: rect.c } } });
  };

  const pasteText = (table: TableId, text: string) => {
    setActiveTable(table);
    dispatch({ type: 'PASTE_TEXT', table, text });
  };

  const runDemo = (demo: DemoKind) => {
    setActiveTable('dest');
    dispatch({ type: 'LOAD_DEMO', demo });
  };

  const readSystemClipboard = useCallback(async () => {
    let text = '';
    try {
      text = await navigator.clipboard.readText();
    } catch {
      dispatch({
        type: 'SET_CLIPBOARD',
        payload: { kind: 'text', block: { rows: 0, cols: 0, cells: [] }, label: '空' },
        notice: {
          tone: 'warn',
          text: '浏览器未授权读取系统剪贴板。可以点“粘贴文本”手动粘贴，或使用 ⌘V。',
        },
      });
      return;
    }
    if (!text) {
      dispatch({ type: 'PASTE_TEXT', table: 'dest', text: '   ' });
      return;
    }
    setTextDraft(text);
    dispatch({ type: 'PASTE_TEXT', table: activeTable, text });
  }, [activeTable]);

  return (
    <div className="app">
      <header className="app-head">
        <div>
          <h1>讲义表格 · 合并单元格复制粘贴练习台</h1>
          <p>两张内置表模拟来源与目的地。复制、粘贴、冲突与撤销都先在预览里确认，再落表。</p>
        </div>
        <div className="head-actions">
          <button onClick={() => runDemo('half-move')}>用例：半块覆盖（移动起点）</button>
          <button onClick={() => runDemo('half-split')}>用例：半块覆盖（拆开目标）</button>
          <button onClick={() => runDemo('text-growth')}>用例：尾部纯文本 + 扩表</button>
          <button onClick={() => dispatch({ type: 'RESET' })} className="ghost-btn">
            重置
          </button>
        </div>
      </header>

      {state.notice && <div className={`notice ${state.notice.tone}`}>{state.notice.text}</div>}

      <main className="workspace">
        <div className="tables-col">
          <TableGrid
            tableId="source"
            title="来源表"
            grid={state.tables.source.grid}
            selection={state.tables.source.selection}
            plan={state.preview?.table === 'source' ? plan : null}
            activeTable={activeTable}
            onSelect={(table, anchor, focus) => dispatch({ type: 'SELECT', table, anchor, focus })}
            onActivate={setActiveTable}
            onPasteText={pasteText}
            onCopy={copyFrom}
            onRequestPreview={openPreview}
          />
          <div className="source-actions">
            <button onClick={() => copyFrom('source')}>复制来源选区</button>
            <span>
              当前选区 {describeRect(selRectSource)}
              {describeRect(actualSourceRect) !== describeRect(selRectSource) &&
                ` · 选区切到半块合并，实际复制 ${describeRect(actualSourceRect)}`}
            </span>
            <button onClick={() => dispatch({ type: 'MERGE', table: 'source' })}>合并选区</button>
            <button onClick={() => dispatch({ type: 'SPLIT', table: 'source' })}>拆分选区</button>
            <button
              onClick={() => dispatch({ type: 'UNDO', table: 'source' })}
              disabled={state.tables.source.past.length === 0}
            >
              撤销（{state.tables.source.past.length}）
            </button>
            <button
              onClick={() => dispatch({ type: 'REDO', table: 'source' })}
              disabled={state.tables.source.future.length === 0}
            >
              恢复（{state.tables.source.future.length}）
            </button>
          </div>

          <TableGrid
            tableId="dest"
            title="目的地表"
            grid={state.tables.dest.grid}
            selection={state.tables.dest.selection}
            plan={state.preview?.table === 'dest' ? plan : null}
            activeTable={activeTable}
            onSelect={(table, anchor, focus) => dispatch({ type: 'SELECT', table, anchor, focus })}
            onActivate={setActiveTable}
            onPasteText={pasteText}
            onCopy={copyFrom}
            onRequestPreview={openPreview}
          />
          <div className="dest-actions">
            <button onClick={() => openPreview('dest')} disabled={!state.clipboard}>
              预览粘贴到选区起点
            </button>
            <button onClick={() => dispatch({ type: 'MERGE', table: 'dest' })}>合并选区</button>
            <button onClick={() => dispatch({ type: 'SPLIT', table: 'dest' })}>拆分选区</button>
            <button
              onClick={() => dispatch({ type: 'UNDO', table: 'dest' })}
              disabled={state.tables.dest.past.length === 0}
            >
              撤销
            </button>
            <button
              onClick={() => dispatch({ type: 'REDO', table: 'dest' })}
              disabled={state.tables.dest.future.length === 0}
            >
              恢复
            </button>
            <span className="hint">目的地选区 {describeRect(selRectDest)}</span>
          </div>
        </div>

        <div className="side-col">
          <SidePanel
            clipboard={state.clipboard}
            textDraft={textDraft}
            onTextDraft={setTextDraft}
            onReadSystemClipboard={readSystemClipboard}
            onPasteText={() => dispatch({ type: 'PASTE_TEXT', table: 'dest', text: textDraft })}
            destSelection={selRectDest}
            destGrid={state.tables.dest.grid}
            history={{ past: state.tables.dest.past, future: state.tables.dest.future }}
            onUndo={() => dispatch({ type: 'UNDO', table: 'dest' })}
            onRedo={() => dispatch({ type: 'REDO', table: 'dest' })}
          />
          {state.preview && plan && (
            <PreviewPanel
              plan={plan}
              table={state.preview.table}
              clipboard={state.clipboard}
              onMode={(mode) => dispatch({ type: 'UPDATE_PREVIEW', patch: { mode, candidateIndex: 0 } })}
              onCandidate={(candidateIndex) => dispatch({ type: 'UPDATE_PREVIEW', patch: { candidateIndex } })}
              onSimplify={(simplify) => dispatch({ type: 'UPDATE_PREVIEW', patch: { simplify } })}
              onCommit={commit}
              onCancel={cancel}
            />
          )}
        </div>
      </main>
      <footer className="app-foot">
        <span>文字为空但值为 0 的格子在合并、拆分、粘贴里都会保留；预览结果就是实际落表结果。</span>
      </footer>
    </div>
  );
}

async function writeSystemClipboard(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    }
  } catch {
    // 写剪贴板失败不影响页面内复制；用户仍可用 ⌘C / ⌘V 走系统剪贴板。
  }
}


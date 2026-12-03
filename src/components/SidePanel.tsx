import { useState } from 'react';
import { describeRect } from './TableGrid';
import type { ClipboardPayload, Grid, Rect } from '../model/types';
import type { Snapshot } from '../model/session';

interface SidePanelProps {
  clipboard: ClipboardPayload | null;
  textDraft: string;
  onTextDraft: (value: string) => void;
  onReadSystemClipboard: () => void;
  onPasteText: () => void;
  destSelection: Rect;
  destGrid: Grid;
  history: { past: Snapshot[]; future: Snapshot[] };
  onUndo: () => void;
  onRedo: () => void;
}

export function SidePanel(props: SidePanelProps) {
  const { clipboard, textDraft, onTextDraft, onReadSystemClipboard, onPasteText, destSelection, destGrid, history, onUndo, onRedo } = props;
  const [showHistory, setShowHistory] = useState(false);

  return (
    <section className="panel side" aria-label="剪贴板与历史">
      <header className="panel-head">
        <h2>剪贴板</h2>
        {clipboard && <span className={`chip ${clipboard.kind}`}>{clipboard.kind === 'block' ? '内置复制' : '纯文本'}</span>}
      </header>

      {clipboard ? (
        <div className="clip-info">
          <p>{clipboard.label}</p>
          <p className="clip-meta">
            {clipboard.block.rows} 行 × {clipboard.block.cols} 列 ·
            {clipboard.block.cells.filter((cell) => cell.rows > 1 || cell.cols > 1).length} 个合并块 ·
            {clipboard.block.cells.filter((cell) => cell.value !== null).length} 个带值格
          </p>
        </div>
      ) : (
        <p className="clip-empty">还没有内容：在来源表拖选后按 ⌘C，或粘贴下面的一段普通文本。</p>
      )}

      <div className="text-entry">
        <label htmlFor="paste-text">粘贴普通分行分列文本</label>
        <textarea
          id="paste-text"
          value={textDraft}
          onChange={(event) => onTextDraft(event.target.value)}
          rows={4}
          placeholder={'语文组\t古诗文阅读\t张老师\t2\n数学组\t函数专题\t李老师\t0'}
        />
        <div className="text-entry-actions">
          <button onClick={onPasteText} disabled={textDraft.trim() === ''}>
            用这段文本预览
          </button>
          <button onClick={onReadSystemClipboard}>读取系统剪贴板</button>
        </div>
      </div>

      <div className="dest-state">
        <h3>目的地表</h3>
        <p>
          当前选区 <strong>{describeRect(destSelection)}</strong> · {destGrid.rows}×{destGrid.cols}
        </p>
        <p className="muted">粘贴起点取选区左上角；也可在预览里换候选起点。</p>
      </div>

      <div className="history">
        <h3>操作历史</h3>
        <div className="history-actions">
          <button onClick={onUndo} disabled={history.past.length === 0}>
            撤销（{history.past.length}）
          </button>
          <button onClick={onRedo} disabled={history.future.length === 0}>
            恢复（{history.future.length}）
          </button>
          <button className="ghost-btn" onClick={() => setShowHistory((v) => !v)}>
            {showHistory ? '收起' : '查看'}
          </button>
        </div>
        {showHistory && (
          <ul className="history-list">
            {history.past.length === 0 && <li className="muted">还没有可撤销的操作</li>}
            {history.past
              .slice()
              .reverse()
              .map((snapshot, index) => (
                <li key={`${snapshot.label}-${index}`}>
                  <span>{snapshot.label}</span>
                  <small>选区 {describeRect(selectionRectOf(snapshot))}</small>
                </li>
              ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function selectionRectOf(snapshot: Snapshot): Rect {
  const { selection, grid } = snapshot;
  return {
    r: Math.min(selection.anchor.r, selection.focus.r),
    c: Math.min(selection.anchor.c, selection.focus.c),
    rows: Math.abs(selection.anchor.r - selection.focus.r) + 1,
    cols: Math.abs(selection.anchor.c - selection.focus.c) + 1,
  };
}

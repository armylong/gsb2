import type { Layout } from '../braille/types';
import type { PlacedCell } from '../braille/types';
import { BrailleCell, type BrailleCellState } from './BrailleCell';

interface ProofViewProps {
  layout: Layout;
  specLabel: string;
  sampleName: string;
  matchIds: Set<string>;
  inspectCellId: string | null;
  movedOffsets: Set<number>;
  flashCellId: string | null;
  showMoveMarks: boolean;
  onCellClick: (p: PlacedCell) => void;
}

export function ProofView({
  layout,
  specLabel,
  sampleName,
  matchIds,
  inspectCellId,
  movedOffsets,
  flashCellId,
  showMoveMarks,
  onCellClick,
}: ProofViewProps) {
  return (
    <div className="proof-pages">
      {layout.pages.map((page) => (
        <article className="proof-sheet" key={page.index} data-page={page.index + 1}>
          <aside className="sheet-margin" aria-hidden="false">
            <span className="sheet-page-num">{page.index + 1}</span>
            <span className="sheet-page-total">/ {layout.totalPages}</span>
            <span className="sheet-margin-label">页</span>
          </aside>
          <div className="sheet-body">
            <header className="sheet-head">
              <span className="sheet-head-title">{sampleName}</span>
              <span className="sheet-head-meta">
                {specLabel} · {layout.spec.cols} 格/行 · {layout.spec.linesPerPage} 行/页
              </span>
            </header>
            <div className="sheet-lines">
              {page.lines.map((line) => (
                <div className="bline-row" key={line.index} data-line-index={line.index}>
                  <span className="line-no" aria-hidden="true">
                    {String(line.lineInPage + 1).padStart(2, '0')}
                  </span>
                  <div className={`bline${line.splitBefore ? ' bline--split-before' : ''}`}>
                    {line.cells.map((p) => {
                      const state: BrailleCellState = {
                        matched: matchIds.has(p.cell.id),
                        inspected: inspectCellId === p.cell.id,
                        moved: showMoveMarks && movedOffsets.has(p.cell.sourceStart),
                        flash: flashCellId === p.cell.id,
                      };
                      return <BrailleCell key={p.cell.id} placed={p} state={state} onClick={onCellClick} />;
                    })}
                    {line.cells.length === 0 && <span className="blank-line-note">（空行）</span>}
                  </div>
                  {line.splitAfter && (
                    <span className="split-tag" title="长词在本行末尾拆开，剩余字符续到下一行；提示点仍跟随其修饰字符">
                      拆
                    </span>
                  )}
                </div>
              ))}
            </div>
            <footer className="sheet-foot">
              <span>图书角英文盲文标签 · 校样</span>
              <span>第 {page.index + 1} 页 / 共 {layout.totalPages} 页</span>
            </footer>
          </div>
        </article>
      ))}
    </div>
  );
}

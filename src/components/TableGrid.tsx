import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { rectFromSelection, settleRectToMerges } from '../model/gridOps';
import type { Coord, Grid, PastePlan, Rect, TableId, TableSelection } from '../model/types';

const CELL_W = 104;
const CELL_H = 36;

interface TableGridProps {
  tableId: TableId;
  title: string;
  grid: Grid;
  selection: TableSelection;
  plan: PastePlan | null;
  activeTable: TableId;
  onSelect: (tableId: TableId, anchor: Coord, focus: Coord) => void;
  onActivate: (tableId: TableId) => void;
  onPasteText: (tableId: TableId, text: string) => void;
  onCopy: (tableId: TableId) => void;
  onRequestPreview: (tableId: TableId) => void;
}

interface Highlight {
  key: string;
  rect: Rect;
  kind: 'cover' | 'conflict' | 'fragment' | 'requested' | 'growth';
}

function rectKey(prefix: string, rect: Rect): string {
  return `${prefix}:${rect.r},${rect.c},${rect.rows},${rect.cols}`;
}

function buildHighlights(plan: PastePlan | null): Highlight[] {
  if (!plan) return [];
  const list: Highlight[] = [];
  if (plan.ok) {
    list.push({ key: rectKey('cover', plan.region), rect: plan.region, kind: 'cover' });
  }
  for (const conflict of plan.conflicts) {
    list.push({
      key: rectKey('conflict', conflict.intersection),
      rect: conflict.intersection,
      kind: 'conflict',
    });
  }
  for (const fragment of plan.fragments) {
    list.push({
      key: rectKey('fragment', fragment),
      rect: { r: fragment.r, c: fragment.c, rows: fragment.rows, cols: fragment.cols },
      kind: 'fragment',
    });
  }
  if (plan.growth.rows > 0 || plan.growth.cols > 0) {
    list.push({
      key: 'growth',
      rect: {
        r: plan.region.r,
        c: plan.region.c,
        rows: plan.region.rows,
        cols: plan.region.cols,
      },
      kind: 'growth',
    });
  }
  return list;
}

function clampCoord(grid: Grid, coord: Coord): Coord {
  return {
    r: Math.max(0, Math.min(grid.rows - 1, coord.r)),
    c: Math.max(0, Math.min(grid.cols - 1, coord.c)),
  };
}

function colLetter(c: number): string {
  let n = c;
  let label = '';
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return label;
}

export function TableGrid(props: TableGridProps) {
  const { tableId, title, grid, selection, plan, activeTable, onSelect, onActivate, onPasteText, onCopy, onRequestPreview } = props;
  const dragRef = useRef<{ active: boolean; anchor: Coord }>({ active: false, anchor: selection.anchor });
  const rootRef = useRef<HTMLDivElement>(null);

  const selRect = rectFromSelection(grid, selection.anchor, selection.focus);
  const highlights = useMemo(() => buildHighlights(plan), [plan]);

  const previewRows = plan ? plan.region.r + plan.region.rows : 0;
  const previewCols = plan ? plan.region.c + plan.region.cols : 0;
  const displayRows = Math.max(grid.rows, previewRows);
  const displayCols = Math.max(grid.cols, previewCols);
  const growthRows = Math.max(0, displayRows - grid.rows);
  const growthCols = Math.max(0, displayCols - grid.cols);

  useEffect(() => {
    const onUp = () => {
      dragRef.current.active = false;
    };
    window.addEventListener('mouseup', onUp);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  const startDrag = (coord: Coord, extend: boolean) => {
    // Shift+点击直接扩选到该格，锚点保持；普通点击重新开始一个拖选。
    const anchor = extend ? selection.anchor : coord;
    dragRef.current = { active: true, anchor };
    onSelect(tableId, anchor, coord);
  };

  const extendDrag = (coord: Coord) => {
    if (!dragRef.current.active) return;
    onSelect(tableId, dragRef.current.anchor, coord);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const { key } = event;
    if ((event.metaKey || event.ctrlKey) && (key === 'c' || key === 'C')) {
      event.preventDefault();
      onCopy(tableId);
      return;
    }
    if (key === 'Enter') {
      event.preventDefault();
      onRequestPreview(tableId);
      return;
    }
    const focus = selection.focus;
    const delta: Record<string, Coord> = {
      ArrowUp: { r: focus.r - 1, c: focus.c },
      ArrowDown: { r: focus.r + 1, c: focus.c },
      ArrowLeft: { r: focus.r, c: focus.c - 1 },
      ArrowRight: { r: focus.r, c: focus.c + 1 },
    };
    const target = delta[key];
    if (!target) return;
    event.preventDefault();
    const next = clampCoord(grid, target);
    if (next.r === focus.r && next.c === focus.c) return;
    if (event.shiftKey) {
      onSelect(tableId, selection.anchor, next);
    } else {
      onSelect(tableId, next, next);
    }
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData.getData('text/plain');
    if (!text) return;
    event.preventDefault();
    onPasteText(tableId, text);
  };

  const cellDivs = grid.cells.map((cell) => {
    const selected = selRect.r <= cell.r + cell.rows - 1 && selRect.c <= cell.c + cell.cols - 1 && selRect.r + selRect.rows - 1 >= cell.r && selRect.c + selRect.cols - 1 >= cell.c;
    const insideCover = plan?.ok && cellFullyInside(plan.region, cell);
    return (
      <div
        key={cell.id}
        className={[
          'sheet-cell',
          cell.rows > 1 || cell.cols > 1 ? 'merged' : '',
          selected ? 'selected' : '',
          insideCover ? 'covered' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        style={{
          gridRow: `${cell.r + 1} / span ${cell.rows}`,
          gridColumn: `${cell.c + 1} / span ${cell.cols}`,
        }}
        data-r={cell.r}
        data-c={cell.c}
        onMouseDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          rootRef.current?.focus();
          onActivate(tableId);
          startDrag({ r: cell.r, c: cell.c }, event.shiftKey);
        }}
        onMouseEnter={() => extendDrag({ r: cell.r, c: cell.c })}
        title={`${colLetter(cell.c)}${cell.r + 1}${cell.rows > 1 || cell.cols > 1 ? ` · ${cell.rows}×${cell.cols} 合并` : ''}${
          cell.value !== null ? ` · 值 ${cell.value}` : ''
        }`}
      >
        <span className="cell-text">{cell.text !== '' ? cell.text : cell.value !== null ? String(cell.value) : ''}</span>
        {cell.value !== null && <span className="cell-value">#{cell.value}</span>}
        {(cell.rows > 1 || cell.cols > 1) && <span className="merge-badge">{cell.rows}×{cell.cols}</span>}
      </div>
    );
  });

  return (
    <section className={`table-panel ${activeTable === tableId ? 'active' : ''}`} aria-label={title}>
      <header className="table-head">
        <h2>{title}</h2>
        <span className="dims">
          {grid.rows} 行 × {grid.cols} 列
        </span>
      </header>
      <div
        className="sheet-scroll"
        ref={rootRef}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onFocus={() => onActivate(tableId)}
        aria-label={`${title}，方向键移动，Shift+方向键扩选，Enter 预览粘贴`}
      >
        <div className="sheet">
          <div className="corner" />
          <div
            className="col-heads"
            style={{ gridTemplateColumns: `repeat(${displayCols}, ${CELL_W}px)`, width: displayCols * CELL_W }}
          >
            {Array.from({ length: displayCols }, (_, c) => (
              <span key={c} className={`head ${c >= grid.cols ? 'beyond' : ''}`}>
                {colLetter(c)}
              </span>
            ))}
          </div>
          <div
            className="row-heads"
            style={{ gridTemplateRows: `repeat(${displayRows}, ${CELL_H}px)` }}
          >
            {Array.from({ length: displayRows }, (_, r) => (
              <span key={r} className={`head ${r >= grid.rows ? 'beyond' : ''}`}>
                {r + 1}
              </span>
            ))}
          </div>
          <div
            className="grid-area"
            style={{
              width: displayCols * CELL_W,
              height: displayRows * CELL_H,
            }}
          >
            <div
              className="cells"
              style={{
                gridTemplateColumns: `repeat(${displayCols}, ${CELL_W}px)`,
                gridTemplateRows: `repeat(${displayRows}, ${CELL_H}px)`,
              }}
            >
              {cellDivs}
              {growthRows > 0 &&
                Array.from({ length: growthRows }, (_, r) =>
                  Array.from({ length: displayCols }, (_, c) => (
                    <div
                      key={`new-${r}-${c}`}
                      className="sheet-cell ghost"
                      style={{ gridRow: `${grid.rows + r + 1}`, gridColumn: `${c + 1}` }}
                    />
                  )),
                )}
              {growthCols > 0 &&
                Array.from({ length: growthCols }, (_, c) =>
                  Array.from({ length: grid.rows }, (_, r) => (
                    <div
                      key={`newc-${c}-${r}`}
                      className="sheet-cell ghost"
                      style={{ gridRow: `${r + 1}`, gridColumn: `${grid.cols + c + 1}` }}
                    />
                  )),
                )}
            </div>
            <div className="overlay-layer" aria-hidden="true">
              {plan && (
                <div
                  className="ov requested"
                  style={toBox(plan.requestedRegion)}
                  title={`请求起点：${describeRect(plan.requestedRegion)}`}
                />
              )}
              {highlights.map((h) => (
                <div key={h.key} className={`ov ${h.kind}`} style={toBox(h.rect)} />
              ))}
              <div className="ov selection" style={toBox(selRect)} />
              <div
                className="ov focus"
                style={toBox({ r: selection.focus.r, c: selection.focus.c, rows: 1, cols: 1 })}
              />
            </div>
          </div>
        </div>
      </div>
      <footer className="table-foot">
        <span>
          选中 <strong>{describeRect(selRect)}</strong>
          {needsExpansion(grid, selRect) && (
            <>
              <em> · 选区切到半块合并</em>
              {' '}
              按完整合并块处理为 <strong>{describeRect(settleRectToMerges(grid, selRect))}</strong>
            </>
          )}
        </span>
        <span className="hint">拖选 / Shift+方向键 · ⌘C 复制 · ⌘V 粘贴 · Enter 预览</span>
      </footer>
    </section>
  );
}

function toBox(rect: Rect): CSSProperties {
  return {
    left: rect.c * CELL_W,
    top: rect.r * CELL_H,
    width: rect.cols * CELL_W,
    height: rect.rows * CELL_H,
  };
}

function describeRect(rect: Rect): string {
  const a = `${colLetter(rect.c)}${rect.r + 1}`;
  const b = `${colLetter(rect.c + rect.cols - 1)}${rect.r + rect.rows}`;
  return `${a}:${b}（${rect.rows}×${rect.cols}）`;
}

function needsExpansion(grid: Grid, rect: Rect): boolean {
  // 与模型层同一个判定：外扩后矩形变了，就说明选区切到了半块合并。
  const settled = settleRectToMerges(grid, rect);
  return settled.rows !== rect.rows || settled.cols !== rect.cols || settled.r !== rect.r || settled.c !== rect.c;
}

function cellFullyInside(region: Rect, cell: { r: number; c: number; rows: number; cols: number }): boolean {
  return (
    cell.r >= region.r &&
    cell.c >= region.c &&
    cell.r + cell.rows <= region.r + region.rows &&
    cell.c + cell.cols <= region.c + region.cols
  );
}

export { colLetter, describeRect, CELL_W, CELL_H };

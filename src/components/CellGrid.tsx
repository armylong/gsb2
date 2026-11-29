import { useMemo } from 'react';
import type { Cell, Hinge, Item, Side } from '../types';
import {
  blockedSet,
  cellKey,
  formatNum,
  getGrid,
  itemTouchesSide,
  itemViewCells,
  numberWidth,
  sameCell,
  viewCell,
} from '../geometry';

interface CellGridProps {
  gridId: string;
  hinge: Hinge;
  side: Side;
  items: Item[];
  blocked: Cell[];
  selected: Cell | null;
  blockMode: boolean;
  activeItemId: string | null;
  onCellClick: (view: Cell) => void;
}

interface RenderedItem {
  item: Item;
  cells: Cell[];
}

export function CellGrid({
  gridId,
  hinge,
  side,
  items,
  blocked,
  selected,
  blockMode,
  activeItemId,
  onCellClick,
}: CellGridProps) {
  const grid = getGrid(gridId);
  const width = numberWidth(grid);
  const blockedKeys = blockedSet(grid, blocked);

  // 该面可见的器材(A 面器材只在 A 面出现, 以此类推), 带视角坐标
  const visibleItems = useMemo<RenderedItem[]>(
    () =>
      items
        .filter((it) => it.anchor && itemTouchesSide(it, side))
        .map((item) => ({ item, cells: itemViewCells(grid, hinge, side, item) })),
    [items, grid, hinge, side],
  );

  const itemAt = new Map<string, RenderedItem>();
  for (const rendered of visibleItems) {
    for (const c of rendered.cells) itemAt.set(cellKey(c), rendered);
  }

  const selectedView = selected ? viewCell(grid, hinge, side, selected) : null;

  const cells: Cell[] = [];
  for (let r = 0; r < grid.rows; r += 1) {
    for (let c = 0; c < grid.cols; c += 1) cells.push({ r, c });
  }

  return (
    <div
      className="cell-grid"
      role="grid"
      aria-label={`${side} 面格子图`}
      style={{ gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))` }}
    >
      {cells.map((view) => {
        const key = cellKey(view);
        const isBlocked = blockedKeys.has(key);
        const rendered = itemAt.get(key);
        const isAnchor = rendered ? sameCell(rendered.cells[0], view) : false;
        const isSelected = selectedView ? sameCell(selectedView, view) : false;
        const isActiveItem = rendered ? rendered.item.id === activeItemId : false;
        const num = view.r * grid.cols + view.c + 1;
        const classes = ['cell'];
        if (isBlocked) classes.push('is-blocked');
        if (rendered) classes.push(rendered.item.draft ? 'is-draft' : 'is-placed');
        if (isSelected) classes.push('is-selected');
        if (isActiveItem) classes.push('is-active-item');
        if (blockMode) classes.push('is-block-mode');
        return (
          <button
            type="button"
            key={key}
            role="gridcell"
            className={classes.join(' ')}
            style={rendered && isAnchor ? { background: rendered.item.color } : undefined}
            aria-label={`${side} 面第 ${num} 格`}
            aria-pressed={isSelected}
            onClick={() => onCellClick(view)}
          >
            <span className="cell-num">{formatNum(num, width)}</span>
            {rendered && isAnchor && (
              <span className="cell-item-label">
                {rendered.item.code}
                {rendered.item.size > 1 ? ` ×${rendered.item.size}` : ''}
                {rendered.item.draft ? ' 草案' : ''}
              </span>
            )}
            {isBlocked && <span className="cell-blocked-mark">封</span>}
          </button>
        );
      })}
    </div>
  );
}

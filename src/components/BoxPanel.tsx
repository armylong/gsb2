import type { BoxState, Cell, Item, Side } from '../types';
import {
  formatNum,
  getGrid,
  HINGE_LABELS,
  numberWidth,
  viewNumber,
} from '../geometry';
import { CellGrid } from './CellGrid';

interface BoxPanelProps {
  box: BoxState;
  side: Side;
  selected: Cell | null;
  activeItem: Item | null;
  blockMode: boolean;
  onToggleBlockMode: () => void;
  onCellClick: (side: Side, view: Cell) => void;
  onJumpBlocked: (cell: Cell) => void;
}

/** 单面盒子面板: 方格图 + 该面封格列表 + 选中格的两面号码对照 */
export function BoxPanel({
  box,
  side,
  selected,
  activeItem,
  blockMode,
  onToggleBlockMode,
  onCellClick,
  onJumpBlocked,
}: BoxPanelProps) {
  const grid = getGrid(box.gridId);
  const width = numberWidth(grid);
  const hingeClass = `hinge-${box.hinge}-${side}`;

  return (
    <section className={`panel box-panel ${hingeClass}`}>
      <header className="box-panel-head">
        <h2>{side === 'A' ? 'A 面(盖子侧)' : 'B 面(底面侧)'}</h2>
        <button
          type="button"
          className={`btn small ${blockMode ? 'primary' : 'ghost'}`}
          aria-pressed={blockMode}
          onClick={onToggleBlockMode}
          title="封格模式下点格子可标记/取消坏格或不可用格"
        >
          {blockMode ? '封格模式: 开' : '封格模式: 关'}
        </button>
      </header>
      <p className="hint">
        {blockMode
          ? '点击格子标记或取消封格(封格会挡住摆放)'
          : activeItem
            ? `正在摆放 ${activeItem.code}, 点击本面格子落位`
            : '点击格子选中, 两面会同时高亮同一个物理格'}
      </p>
      <CellGrid
        gridId={box.gridId}
        hinge={box.hinge}
        side={side}
        items={box.items}
        blocked={box.blocked[side]}
        selected={selected}
        blockMode={blockMode}
        activeItemId={activeItem?.id ?? null}
        onCellClick={(view) => onCellClick(side, view)}
      />
      <div className="panel-foot">
        {selected && (
          <div className="selected-info">
            选中物理格 行 {selected.r + 1} 列 {selected.c + 1}: A 面叫
            <strong> {formatNum(viewNumber(grid, box.hinge, 'A', selected), width)} </strong>
            号, B 面叫
            <strong> {formatNum(viewNumber(grid, box.hinge, 'B', selected), width)} </strong>号
          </div>
        )}
        <div className="blocked-list">
          <span className="muted">本面封格: </span>
          {box.blocked[side].length === 0 && <span className="muted">无</span>}
          {box.blocked[side].map((cell) => (
            <button
              type="button"
              key={`${cell.r}-${cell.c}`}
              className="blocked-chip"
              onClick={() => onJumpBlocked(cell)}
              title="跳到该格"
            >
              {formatNum(viewNumber(grid, box.hinge, side, cell), width)}
            </button>
          ))}
        </div>
        <p className="hint hinge-hint">当前 {HINGE_LABELS[box.hinge]}, 粗边框为铰链边</p>
      </div>
    </section>
  );
}

import type { BoxState, Cell, Side } from '../types';
import {
  canonicalCell,
  formatNum,
  getGrid,
  itemSideLabel,
  numberWidth,
  occupiedCells,
  viewNumber,
} from '../geometry';

interface ItemListProps {
  box: BoxState;
  selected: Cell | null;
  activeItemId: string | null;
  onLocate: (itemId: string) => void;
  onActivate: (itemId: string) => void;
  onRemove: (itemId: string) => void;
  registerRow: (itemId: string, el: HTMLLIElement | null) => void;
}

/** 器材清单: 点编号可在图上定位, 也可拿起器材进入摆放模式; 草案单独提示 */
export function ItemList({ box, selected, activeItemId, onLocate, onActivate, onRemove, registerRow }: ItemListProps) {
  const grid = getGrid(box.gridId);
  const width = numberWidth(grid);
  const selectedKey = selected ? `${selected.r}:${selected.c}` : null;

  return (
    <section className="panel item-list-panel">
      <h2>器材清单与草案</h2>
      <p className="hint">点编号 → 图上定位; 点「拿起摆放」→ 再点格子落位。冲突摆放保留为草案, 不占用格子。</p>
      <ul className="item-list">
        {box.items.map((item) => {
          const cells = occupiedCells(item);
          const coversSelected = selectedKey !== null && cells.some((c) => `${c.r}:${c.c}` === selectedKey);
          const nums = (side: Side): string =>
            cells
              .map((c) => formatNum(viewNumber(grid, box.hinge, side, c), width))
              .join(', ');
          return (
            <li
              key={item.id}
              ref={(el) => registerRow(item.id, el)}
              className={[
                'item-row',
                item.draft ? 'is-draft-row' : '',
                item.anchor ? '' : 'is-unplaced',
                coversSelected ? 'is-related' : '',
                activeItemId === item.id ? 'is-active-row' : '',
              ].join(' ')}
            >
              <div className="item-row-head">
                <button type="button" className="item-code-btn" onClick={() => onLocate(item.id)} title="在两面图上定位此器材">
                  <span className="color-dot" style={{ background: item.color }} />
                  {item.code}
                </button>
                <span className="item-name">{item.name}</span>
                <span className="badge">{itemSideLabel(item.side)}</span>
                {item.size > 1 && <span className="badge">跨 {item.size} 格</span>}
                {item.draft && <span className="badge badge-draft">草案</span>}
                {!item.anchor && <span className="badge badge-pending">待处理</span>}
              </div>
              <div className="item-row-body">
                {item.anchor ? (
                  <div className="item-positions">
                    {itemTouches(item, 'A') && <span>A 面号: {nums('A')}</span>}
                    {itemTouches(item, 'B') && <span>B 面号: {nums('B')}</span>}
                  </div>
                ) : (
                  <div className="item-positions muted">尚未摆放</div>
                )}
                {item.draft && item.reason && <div className="draft-reason">冲突原因: {item.reason}</div>}
                <div className="item-actions">
                  <button type="button" className="btn small" onClick={() => onActivate(item.id)}>
                    {item.anchor ? '拿起重摆' : '拿起摆放'}
                  </button>
                  {item.anchor && (
                    <button type="button" className="btn small ghost" onClick={() => onRemove(item.id)}>
                      取下
                    </button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function itemTouches(item: BoxState['items'][number], side: Side): boolean {
  return item.side === 'AB' || item.side === side;
}

interface ChecklistProps {
  box: BoxState;
  order: 'code' | 'position';
  onJump: (cell: Cell, itemId: string | null, side: Side) => void;
}

/**
 * 可打印核对清单.
 * - 按编号: 每件器材一行(两面共用槽只算一件), 同时列出两面叫法
 * - 按位置: A/B 各一组, 按该面号码顺序逐格列出; 共用槽在两页都出现但指向同一件
 */
export function Checklist({ box, order, onJump }: ChecklistProps) {
  const grid = getGrid(box.gridId);
  const width = numberWidth(grid);

  const placed = box.items.filter((it) => it.anchor);
  const codeRows = [...placed].sort((a, b) => a.code.localeCompare(b.code, 'zh-Hans-CN'));

  const buildPositionRows = (side: Side) => {
    const rows: { num: number; cell: Cell; item: BoxState['items'][number] | null; blocked: boolean }[] = [];
    const blockKeys = new Set(box.blocked[side].map((c) => `${c.r}:${c.c}`));
    for (let n = 1; n <= grid.rows * grid.cols; n += 1) {
      const idx = n - 1;
      const view = { r: Math.floor(idx / grid.cols), c: idx % grid.cols };
      // 该面阅读顺序下的视角坐标 -> A 面物理坐标
      const canon = canonicalCell(grid, box.hinge, side, view);
      const item = placed.find(
        (it) => (it.side === 'AB' || it.side === side) && occupiedCells(it).some((c) => c.r === canon.r && c.c === canon.c),
      ) ?? null;
      rows.push({ num: n, cell: canon, item, blocked: blockKeys.has(`${canon.r}:${canon.c}`) });
    }
    return rows;
  };

  return (
    <section className="panel checklist-panel">
      <h2>核对清单(可打印)</h2>
      {order === 'code' ? (
        <div className="print-page">
          <h3>按编号顺序 · {getGrid(box.gridId).name}</h3>
          <table className="check-table">
            <thead>
              <tr>
                <th>核对</th>
                <th>编号</th>
                <th>器材</th>
                <th>槽位</th>
                <th>A 面叫法</th>
                <th>B 面叫法</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {codeRows.map((item) => {
                const aNums = itemTouches(item, 'A')
                  ? occupiedCells(item).map((c) => formatNum(viewNumber(grid, box.hinge, 'A', c), width)).join(', ')
                  : '—';
                const bNums = itemTouches(item, 'B')
                  ? occupiedCells(item).map((c) => formatNum(viewNumber(grid, box.hinge, 'B', c), width)).join(', ')
                  : '—';
                return (
                  <tr
                    key={item.id}
                    className={item.draft ? 'draft-row' : ''}
                    onClick={() => item.anchor && onJump(occupiedCells(item)[0], item.id, item.side === 'B' ? 'B' : 'A')}
                  >
                    <td><input type="checkbox" aria-label={`核对 ${item.code}`} onClick={(e) => e.stopPropagation()} /></td>
                    <td>{item.code}</td>
                    <td>{item.name}</td>
                    <td>{itemSideLabel(item.side)}</td>
                    <td>{aNums}</td>
                    <td>{bNums}</td>
                    <td>{item.draft ? `草案(${item.reason})` : '已摆放'}</td>
                  </tr>
                );
              })}
              {box.items.filter((i) => !i.anchor).map((item) => (
                <tr key={item.id} className="pending-row">
                  <td><input type="checkbox" aria-label={`核对 ${item.code}`} disabled /></td>
                  <td>{item.code}</td>
                  <td>{item.name}</td>
                  <td>{itemSideLabel(item.side)}</td>
                  <td colSpan={2}>未摆放, 待人工处理</td>
                  <td>待处理</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        ['A', 'B'].map((side) => (
          <div className="print-page" key={side}>
            <h3>
              按实物位置 · {side} 面页 · {getGrid(box.gridId).name}
            </h3>
            <table className="check-table">
              <thead>
                <tr>
                  <th>核对</th>
                  <th>{side} 面号码</th>
                  <th>对面同格号码</th>
                  <th>占用器材</th>
                  <th>备注</th>
                </tr>
              </thead>
              <tbody>
                {buildPositionRows(side as Side).map((row) => {
                  const other: Side = side === 'A' ? 'B' : 'A';
                  const otherNum = formatNum(viewNumber(grid, box.hinge, other, row.cell), width);
                  return (
                    <tr
                      key={`${side}-${row.num}`}
                      className={[
                        row.item?.draft ? 'draft-row' : '',
                        row.blocked ? 'blocked-row' : '',
                      ].join(' ')}
                      onClick={() => onJump(row.cell, row.item?.id ?? null, side as Side)}
                    >
                      <td><input type="checkbox" aria-label={`核对 ${side} 面 ${row.num} 格`} onClick={(e) => e.stopPropagation()} /></td>
                      <td>{formatNum(row.num, width)}</td>
                      <td>{otherNum}</td>
                      <td>{row.item ? `${row.item.code} ${row.item.name}` : row.blocked ? '封格' : '空'}</td>
                      <td>
                        {row.blocked && '已封格'}
                        {row.item?.draft && `草案: ${row.item.reason}`}
                        {row.item && !row.item.draft && itemSideLabel(row.item.side)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ))
      )}
    </section>
  );
}

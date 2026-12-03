/** 该文件只放可单独测试的表格算法，界面代码不得依赖 DOM。 */
import type { Block, BlockCell, Cell, Coord, Grid, Rect } from './types';

let idCounter = 0;

export function nextCellId(prefix = 'c'): string {
  idCounter += 1;
  return `${prefix}${idCounter}`;
}

export function emptyCell(r: number, c: number, idPrefix = 'c'): Cell {
  return { id: nextCellId(idPrefix), r, c, rows: 1, cols: 1, text: '', value: null };
}

export function cellAt(grid: Grid, r: number, c: number): Cell {
  for (const cell of grid.cells) {
    if (r >= cell.r && r < cell.r + cell.rows && c >= cell.c && c < cell.c + cell.cols) {
      return cell;
    }
  }
  throw new Error(`cell missing at (${r},${c})`);
}

export function normalizeCoord(grid: Grid, coord: Coord): Coord {
  return {
    r: Math.max(0, Math.min(grid.rows - 1, coord.r)),
    c: Math.max(0, Math.min(grid.cols - 1, coord.c)),
  };
}

export function rectFromSelection(grid: Grid, anchor: Coord, focus: Coord): Rect {
  const a = normalizeCoord(grid, anchor);
  const f = normalizeCoord(grid, focus);
  return {
    r: Math.min(a.r, f.r),
    c: Math.min(a.c, f.c),
    rows: Math.abs(a.r - f.r) + 1,
    cols: Math.abs(a.c - f.c) + 1,
  };
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.r < b.r + b.rows && b.r < a.r + a.rows && a.c < b.c + b.cols && b.c < a.c + a.cols;
}

export function intersection(a: Rect, b: Rect): Rect | null {
  if (!intersects(a, b)) return null;
  const r = Math.max(a.r, b.r);
  const c = Math.max(a.c, b.c);
  const endR = Math.min(a.r + a.rows, b.r + b.rows);
  const endC = Math.min(a.c + a.cols, b.c + b.cols);
  return { r, c, rows: endR - r, cols: endC - c };
}

export function sameRect(a: Rect, b: Rect): boolean {
  return a.r === b.r && a.c === b.c && a.rows === b.rows && a.cols === b.cols;
}

/** 选区碰到的全部单元格（只要沾到就返回，用于解释“半块合并”）。 */
export function cellsTouchedByRect(grid: Grid, rect: Rect): Cell[] {
  return grid.cells.filter((cell) => intersects(rect, cell));
}

/** 把矩形逐步外扩，直到所有被碰到的单元格都完整落在矩形内。 */
export function settleRectToMerges(grid: Grid, rect: Rect): Rect {
  let current: Rect = { ...rect };
  for (let guard = 0; guard < grid.rows * grid.cols + 4; guard += 1) {
    let minR = current.r;
    let minC = current.c;
    let maxR = current.r + current.rows;
    let maxC = current.c + current.cols;
    for (const cell of cellsTouchedByRect(grid, current)) {
      minR = Math.min(minR, cell.r);
      minC = Math.min(minC, cell.c);
      maxR = Math.max(maxR, cell.r + cell.rows);
      maxC = Math.max(maxC, cell.c + cell.cols);
    }
    const grown: Rect = { r: minR, c: minC, rows: maxR - minR, cols: maxC - minC };
    if (sameRect(grown, current)) return current;
    current = grown;
  }
  return current;
}

export function rectContainsRect(outer: Rect, inner: Rect): boolean {
  return (
    inner.r >= outer.r &&
    inner.c >= outer.c &&
    inner.r + inner.rows <= outer.r + outer.rows &&
    inner.c + inner.cols <= outer.c + outer.cols
  );
}

/**
 * 取矩形选区的内容。会先外扩到完整合并块，再把外扩矩形内的所有单元格
 * 收进 Block，因此 Block 自身一定是完整铺满的。
 */
export function extractBlock(grid: Grid, rect: Rect): { block: Block; actual: Rect; expanded: boolean } {
  const actual = settleRectToMerges(grid, rect);
  const cells: BlockCell[] = cellsTouchedByRect(grid, actual)
    .slice()
    .sort((a, b) => a.r - b.r || a.c - b.c)
    .map((cell) => ({
      r: cell.r - actual.r,
      c: cell.c - actual.c,
      rows: cell.rows,
      cols: cell.cols,
      text: cell.text,
      value: cell.value,
    }));
  return { block: { rows: actual.rows, cols: actual.cols, cells }, actual, expanded: !sameRect(actual, rect) };
}

/** 逐格拼出 Block 的文本视图，方便写进系统剪贴板。 */
export function blockToDelimitedText(block: Block, delimiter = '\t'): string {
  const rows: string[] = [];
  for (let r = 0; r < block.rows; r += 1) {
    const fields: string[] = [];
    for (let c = 0; c < block.cols; c += 1) {
      const cell = block.cells.find(
        (candidate) =>
          r >= candidate.r &&
          r < candidate.r + candidate.rows &&
          c >= candidate.c &&
          c < candidate.c + candidate.cols,
      );
      if (!cell) {
        fields.push('');
        continue;
      }
      // 值为 0 的格子在剪贴板里也要看得见。
      fields.push(cell.text !== '' ? cell.text : cell.value !== null ? String(cell.value) : '');
    }
    rows.push(fields.join(delimiter));
  }
  return rows.join('\n');
}

/** 校验表格无缝铺满，所有写操作结束前都应该通过。 */
export function assertTiled(grid: Grid, label = 'grid'): void {
  const seen = new Map<string, Cell>();
  let area = 0;
  for (const cell of grid.cells) {
    if (cell.rows < 1 || cell.cols < 1) throw new Error(`${label}: empty cell ${cell.id}`);
    if (cell.r < 0 || cell.c < 0) throw new Error(`${label}: negative origin ${cell.id}`);
    if (cell.r + cell.rows > grid.rows || cell.c + cell.cols > grid.cols) {
      throw new Error(`${label}: cell ${cell.id} out of bounds`);
    }
    area += cell.rows * cell.cols;
    for (let r = cell.r; r < cell.r + cell.rows; r += 1) {
      for (let c = cell.c; c < cell.c + cell.cols; c += 1) {
        const key = `${r}:${c}`;
        const prev = seen.get(key);
        if (prev) throw new Error(`${label}: cells ${prev.id} and ${cell.id} overlap at ${key}`);
        seen.set(key, cell);
      }
    }
  }
  if (area !== grid.rows * grid.cols) {
    throw new Error(`${label}: area ${area} does not cover ${grid.rows}×${grid.cols}`);
  }
}

export function cloneGrid(grid: Grid): Grid {
  return { rows: grid.rows, cols: grid.cols, cells: grid.cells.map((cell) => ({ ...cell })) };
}

/** 只用于测试/预览比较：去掉自增 id 的影响。 */
export function gridSignature(grid: Grid): string {
  const rows: string[] = [];
  for (let r = 0; r < grid.rows; r += 1) {
    const fields: string[] = [];
    for (let c = 0; c < grid.cols; c += 1) {
      const cell = cellAt(grid, r, c);
      fields.push(`${cell.r},${cell.c},${cell.rows},${cell.cols}:${cell.text}:${cell.value === null ? 'null' : cell.value}`);
    }
    rows.push(fields.join('|'));
  }
  return rows.join('\n');
}

import type { Cell, GridDef, Hinge, Item, ItemSide, Orientation, Side } from './types';

export const SIDES: Side[] = ['A', 'B'];

export const HINGE_LABELS: Record<Hinge, string> = {
  top: '上开盖(铰链在上边)',
  bottom: '下开盖(铰链在下边)',
  left: '左开盖(铰链在左边)',
  right: '右开盖(铰链在右边)',
};

/** 盒型预设: 全部为非正方形, 满足"非正方形例子" */
export const GRIDS: GridDef[] = [
  { id: 'g6x4', name: '6 行 × 4 列(24 格)', rows: 6, cols: 4 },
  { id: 'g5x3', name: '5 行 × 3 列(15 格)', rows: 5, cols: 3 },
  { id: 'g4x8', name: '4 行 × 8 列(32 格)', rows: 4, cols: 8 },
  { id: 'g3x5', name: '3 行 × 5 列(15 格)', rows: 3, cols: 5 },
];

export function getGrid(id: string): GridDef {
  return GRIDS.find((g) => g.id === id) ?? GRIDS[0];
}

export function inBounds(grid: GridDef, cell: Cell): boolean {
  return cell.r >= 0 && cell.r < grid.rows && cell.c >= 0 && cell.c < grid.cols;
}

export function sameCell(a: Cell | null, b: Cell | null): boolean {
  if (!a || !b) return false;
  return a.r === b.r && a.c === b.c;
}

export function cellKey(cell: Cell): string {
  return `${cell.r}:${cell.c}`;
}

/** A 面物理坐标 -> 某一面视角下的坐标(翻面即镜像) */
export function viewCell(grid: GridDef, hinge: Hinge, side: Side, cell: Cell): Cell {
  if (side === 'A') return { ...cell };
  switch (hinge) {
    case 'top':
    case 'bottom':
      // 沿水平轴翻: 行序反转
      return { r: grid.rows - 1 - cell.r, c: cell.c };
    case 'left':
    case 'right':
      // 沿竖直轴翻: 列序反转
      return { r: cell.r, c: grid.cols - 1 - cell.c };
  }
}

/** 某一面视角下的坐标 -> A 面物理坐标 */
export function canonicalCell(grid: GridDef, hinge: Hinge, side: Side, cell: Cell): Cell {
  // 镜像是对称操作, 正反同式
  return viewCell(grid, hinge, side, cell);
}

/** 某一面的阅读顺序编号(该面自己的叫法, 从 1 开始, 先行后列) */
export function viewNumber(grid: GridDef, hinge: Hinge, side: Side, cell: Cell): number {
  const v = viewCell(grid, hinge, side, cell);
  return v.r * grid.cols + v.c + 1;
}

/** 把该面阅读顺序编号反查为 A 面物理坐标 */
export function cellFromViewNumber(
  grid: GridDef,
  hinge: Hinge,
  side: Side,
  num: number,
): Cell | null {
  if (num < 1 || num > grid.rows * grid.cols) return null;
  const idx = num - 1;
  const v: Cell = { r: Math.floor(idx / grid.cols), c: idx % grid.cols };
  return canonicalCell(grid, hinge, side, v);
}

/** 编号的固定位数, 用于补零显示 */
export function numberWidth(grid: GridDef): number {
  return String(grid.rows * grid.cols).length;
}

export function formatNum(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

/** 计算一件器材实际占据的物理格(A 面坐标) */
export function occupiedCells(item: Item): Cell[] {
  if (!item.anchor) return [];
  const out: Cell[] = [];
  for (let i = 0; i < item.size; i += 1) {
    out.push(
      item.orientation === 'h'
        ? { r: item.anchor.r, c: item.anchor.c + i }
        : { r: item.anchor.r + i, c: item.anchor.c },
    );
  }
  return out;
}

/** 器材在某一面上会落到的格(视角坐标), 用于渲染与命中检测 */
export function itemViewCells(
  grid: GridDef,
  hinge: Hinge,
  side: Side,
  item: Item,
): Cell[] {
  return occupiedCells(item).map((cell) => viewCell(grid, hinge, side, cell));
}

/** 从"在某一面点下的视角格 + 摆放方向"反推锚点(A 面坐标, 物理最上/最左格) */
export function anchorFromView(
  grid: GridDef,
  hinge: Hinge,
  side: Side,
  view: Cell,
  size: number,
  orientation: Orientation,
): Cell {
  const canon = canonicalCell(grid, hinge, side, view);
  if (orientation === 'h') {
    // B 面沿竖直轴翻转时, 视角向左 = 物理列增大, 锚点要向物理列减小方向回退
    const minC = side === 'B' && (hinge === 'left' || hinge === 'right')
      ? canon.c - (size - 1)
      : canon.c;
    return { r: canon.r, c: minC };
  }
  // B 面沿水平轴翻转时, 视角向上 = 物理行增大, 锚点向物理行减小方向回退
  const minR = side === 'B' && (hinge === 'top' || hinge === 'bottom')
    ? canon.r - (size - 1)
    : canon.r;
  return { r: minR, c: canon.c };
}

export function itemTouchesSide(item: Item, side: Side): boolean {
  return item.side === 'AB' || item.side === side;
}

/** 该面当前被"正式摆放"占用的物理格 -> 占用者 id(草案不占用) */
export function occupancyMap(
  grid: GridDef,
  items: Item[],
  side: Side,
): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of items) {
    if (item.draft || !item.anchor || !itemTouchesSide(item, side)) continue;
    for (const cell of occupiedCells(item)) {
      if (inBounds(grid, cell)) map.set(cellKey(cell), item.id);
    }
  }
  return map;
}

export function blockedSet(grid: GridDef, cells: Cell[]): Set<string> {
  return new Set(cells.filter((c) => inBounds(grid, c)).map(cellKey));
}

export interface Violation {
  ok: boolean;
  reason: string;
}

/**
 * 校验一次摆放. 注意: 同一件器材自身的格子不算自撞;
 * A 面器材与 B 面器材可以共用同一物理格(两面各自的槽), 只有两面共用槽('AB')会同时检查两面.
 */
export function validatePlacement(
  grid: GridDef,
  hinge: Hinge,
  items: Item[],
  blocked: Record<Side, Cell[]>,
  candidate: Item,
): Violation {
  if (!candidate.anchor) return { ok: false, reason: '未指定位置' };
  const cells = occupiedCells(candidate);
  if (cells.some((c) => !inBounds(grid, c))) {
    return { ok: false, reason: '超出盒子边界' };
  }
  const sides: Side[] = candidate.side === 'AB' ? ['A', 'B'] : [candidate.side];
  for (const side of sides) {
    const blockedMap = blockedSet(grid, blocked[side]);
    for (const cell of cells) {
      if (blockedMap.has(cellKey(cell))) {
        return {
          ok: false,
          reason: `压到 ${side} 面封格 ${formatNum(viewNumber(grid, hinge, side, cell), numberWidth(grid))}`,
        };
      }
    }
    const occ = occupancyMap(grid, items, side);
    for (const cell of cells) {
      const ownerId = occ.get(cellKey(cell));
      if (ownerId && ownerId !== candidate.id) {
        const owner = items.find((it) => it.id === ownerId);
        return {
          ok: false,
          reason: `与 ${owner?.code ?? ownerId} 在 ${side} 面撞格`,
        };
      }
    }
  }
  return { ok: true, reason: '' };
}

/** 器材在指定面上的标签文字 */
export function itemLabel(item: Item): string {
  return `${item.code} ${item.name}${item.side === 'AB' ? '(两面共用)' : ''}`;
}

export function sideLabel(side: Side): string {
  return side === 'A' ? 'A 面(盖子侧)' : 'B 面(底面侧)';
}

export function itemSideLabel(side: ItemSide): string {
  if (side === 'AB') return '两面共用槽';
  return side === 'A' ? '仅 A 面' : '仅 B 面';
}

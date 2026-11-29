/** 观看面: A = 盖子这面, B = 底面 */
export type Side = 'A' | 'B';

/**
 * 开盖方向, 即铰链所在边(以 A 面视角描述).
 * top: 上开盖(铰链在上边), bottom: 下开盖, left: 左开盖, right: 右开盖
 */
export type Hinge = 'top' | 'bottom' | 'left' | 'right';

/** 器材所在槽位的归属面 */
export type ItemSide = Side | 'AB';

/** 横放(沿列方向)或竖放(沿行方向) */
export type Orientation = 'h' | 'v';

/** 以 A 面为基准的物理格坐标 */
export interface Cell {
  r: number;
  c: number;
}

/** 盒型(长方形格数)预设 */
export interface GridDef {
  id: string;
  name: string;
  rows: number;
  cols: number;
}

/** 器材定义 + 摆放记录合一 */
export interface Item {
  id: string;
  /** 编号文字, 如 A-01 */
  code: string;
  name: string;
  size: 1 | 2 | 3;
  side: ItemSide;
  color: string;
  /** 锚点: 器材最上/最左那个物理格的 A 面坐标; null 表示未摆放 */
  anchor: Cell | null;
  orientation: Orientation;
  /** false = 正式摆放, true = 有冲突的草案 */
  draft: boolean;
  /** 草案的冲突原因(校验结果缓存, 渲染时也会重算) */
  reason?: string;
}

/** 一次盒型迁移的单件结果 */
export interface TransferEntry {
  itemId: string;
  code: string;
  name: string;
  applied: boolean;
  reason: string;
}

/** 一次盒型迁移的完整报告 */
export interface TransferReport {
  fromGrid: string;
  toGrid: string;
  at: number;
  entries: TransferEntry[];
}

/** 单个盒型下的状态 */
export interface BoxState {
  gridId: string;
  hinge: Hinge;
  items: Item[];
  /** 每面的封格(坏格/不可用), 存 A 面物理坐标 */
  blocked: Record<Side, Cell[]>;
  transfer: TransferReport | null;
}

export type ListOrder = 'code' | 'position';

export interface PersistedState {
  version: 1;
  currentGridId: string;
  boxes: Record<string, BoxState>;
  selected: Cell | null;
  /** 窄窗口下当前看的一面 */
  narrowSide: Side;
  listOrder: ListOrder;
}

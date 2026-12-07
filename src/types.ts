export type CategoryId = string;

export interface CardData {
  /** 全局唯一、与位置/顺序无关的卡片身份，筛选排序后仍用它认卡 */
  id: number;
  category: CategoryId;
  title: string;
  /** 卡片内容区固有高度（px），同列高度因此有差异 */
  innerHeight: number;
}

export interface CardRect {
  id: number;
  col: number;
  x: number;
  /** 相对可滚动内容左上角的 y（不是视口坐标） */
  y: number;
  w: number;
  h: number;
}

export interface MasonryLayout {
  columnCount: number;
  totalHeight: number;
  cardWidth: number;
  gap: number;
  /** 每列按顺序存放卡片位置 */
  columns: CardRect[][];
  byId: Map<number, CardRect>;
}

export type SelectionMode = 'replace' | 'add' | 'invert';

export interface MarqueeDragState {
  /** 起点（内容坐标），即使起点滚出屏幕也保持不变 */
  originX: number;
  originY: number;
  /** 当前指针位置（内容坐标，自动滚动会持续改写它） */
  curX: number;
  curY: number;
  /** 本轮拖动曾经碰到过的全部卡片身份 */
  touched: Set<number>;
  mode: SelectionMode;
  /** 按下时的已选集合快照；取消时恢复它 */
  baseline: Set<number>;
  /** 起点所在视口坐标，用于判断是否真的形成了拖框 */
  startClientX: number;
  startClientY: number;
  active: boolean;
}

export type SortKey = 'default' | 'title' | 'height';

// 核心领域模型: 样片、网格、计数口径、归属结果。
// 所有坐标都在「样片坐标系」中, 单位是 SVG 用户单位(可理解为毫米级相对单位)。

export interface Vec {
  x: number;
  y: number;
}

/** 网格局部坐标(u 沿列方向, v 沿行方向)。 */
export interface LocalVec {
  u: number;
  v: number;
}

/** 样片上印刷的外框(透明片边框), 轴对齐矩形。 */
export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 一枚印在透明片上的小圆点; r 为半径(与网格同一坐标系)。 */
export interface DotPoint {
  id: string;
  x: number;
  y: number;
  r: number;
  /** 可选的设计说明, 用于内置样片的边界点。 */
  note?: string;
}

/**
 * 方格网配置。
 * (ox, oy) 是网格 0 号格左上角(局部坐标 (0,0))在样片坐标系中的位置;
 * angleDeg 为网格相对样片轴的顺时针旋转角(屏幕 y 向下, 正值视觉上顺时针);
 * cell 为格子边长; cols/rows 为列数/行数。
 */
export interface GridConfig {
  ox: number;
  oy: number;
  angleDeg: number;
  cell: number;
  cols: number;
  rows: number;
}

export interface Sample {
  id: string;
  name: string;
  tagline: string;
  /** SVG 场景画布尺寸(样片坐标系的可视范围)。 */
  width: number;
  height: number;
  frame: FrameRect;
  dots: DotPoint[];
  /** 载入该样片时的默认网格, 设计好的压线/格角对齐都基于它。 */
  defaultGrid: GridConfig;
  /** 首页导览建议选中的格号 "col,row"。 */
  spotlightCell?: CellKey;
}

/** 计数口径: center=按圆心落格; whole=只数整颗圆完全在同一格内。 */
export type Convention = 'center' | 'whole';

/** 格号 = `${列索引},${行索引}`, 均从 0 开始; 它是格子的稳定身份, 与缩放/平移/旋转无关。 */
export type CellKey = string;

/** 格子在本次复核中的状态。 */
export type CellStatus = 'observed' | 'excluded' | 'out-of-range';

/** 点与样片外框的几何关系。 */
export type FrameRelation =
  | 'inside' // 圆心在框内, 圆不碰框线
  | 'frame-line' // 圆心恰好压在框线上
  | 'crosses-frame' // 圆(或圆心)跨过框线但圆心不在框线上
  | 'outside'; // 圆心在框外且整圆不碰框线

/** 圆心相对网格线的位置类型。 */
export type GridBoundaryKind =
  | 'interior' // 圆心在格内
  | 'vertical-line' // 只压一条内部公共竖线
  | 'horizontal-line' // 只压一条内部公共横线
  | 'corner' // 压在公共角(两条线交点)
  | 'outer-line' // 压在网格最外圈外框线(不含角)
  | 'outer-corner' // 压在网格外框角
  | 'outside-grid'; // 圆心在网格覆盖范围之外

export interface CellRef {
  col: number;
  row: number;
  key: CellKey;
}

/** 单个点在某次计数中的完整归属记录(逐点清单的数据源)。 */
export interface PointAssignment {
  point: DotPoint;
  /** 网格局部坐标(旋转/平移逆变换后)。 */
  u: number;
  v: number;
  /** 圆心口径下的归属格; 圆心在网格外时为 null。 */
  centerCell: CellRef | null;
  boundary: GridBoundaryKind;
  /** 人类可读的归属规则说明(页面与 CSV 共用)。 */
  rule: string;
  /** 该点同时压着样片外框与网格线/角(需求 2 的特殊点)。 */
  dualBoundary: boolean;
  frameRelation: FrameRelation;
  /** 圆与样片外框周长的最短距离。 */
  framePerimeterDistance: number;
  /** 当前口径下是否计入某格。 */
  counted: boolean;
  /** 当前口径下计入的格(whole 口径可能因跨线而为 null)。 */
  countedCell: CellRef | null;
  /** whole 口径未计入时的原因。 */
  wholeReason: string | null;
  /** 该归属格在本次结果中的状态。 */
  cellStatus: CellStatus | null;
}

export interface CellResult {
  col: number;
  row: number;
  key: CellKey;
  status: CellStatus;
  /** 当前口径下计入该格的点编号。 */
  pointIds: string[];
  count: number;
  /** 圆心口径下落到该格的全部点(含当前口径不计入的压线点), 便于对比归因。 */
  centerPointIds: string[];
}

export interface CountResult {
  sampleId: string;
  grid: GridConfig;
  convention: Convention;
  excluded: CellKey[];
  cells: Map<CellKey, CellResult>;
  assignments: PointAssignment[];
  /** 汇总数字。 */
  totals: {
    pointCount: number;
    observedCells: number;
    excludedCells: number;
    outOfRangeCells: number;
    observedZeroCells: number;
    countedPoints: number;
    centerAssignedPoints: number;
    outsideGridPoints: number;
    wholeRejectedPoints: number;
    dualBoundaryPoints: number;
    frameEdgePoints: number;
    outsideFramePoints: number;
  };
}

/** 一次冻结的计数快照(对比用)。 */
export interface Snapshot {
  id: string;
  label: string;
  createdAt: number;
  sampleId: string;
  grid: GridConfig;
  convention: Convention;
  excluded: CellKey[];
}

export const cellKey = (col: number, row: number): CellKey => `${col},${row}`;

export function parseCellKey(key: CellKey): CellRef | null {
  const m = /^(-?\d+),(-?\d+)$/.exec(key);
  if (!m) return null;
  const col = Number(m[1]);
  const row = Number(m[2]);
  return { col, row, key };
}

export const cellLabel = (ref: CellRef | CellKey | null | undefined): string => {
  if (!ref) return '—';
  const parsed = typeof ref === 'string' ? parseCellKey(ref) : ref;
  if (!parsed) return String(ref);
  return `第 ${parsed.col + 1} 列 · 第 ${parsed.row + 1} 行`;
};

export const cellShortLabel = (key: CellKey): string => {
  const p = parseCellKey(key);
  return p ? `C${p.col + 1}·R${p.row + 1}` : key;
};

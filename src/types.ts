/**
 * 领域模型类型定义。
 *
 * 设计要点:
 * - 小格用跨批次稳定的 cellId 标识(如 Q-A03);批次内的几何位置只是当次布置,
 *   两个批次即使有小格位置重合,只要 cellId 不同就视为不同小格,绝不按邻近关系自动配对。
 * - 读数分四种互斥状态: ok(可用,含明确为 0)/ zero 归并在 ok 内用 value=0 表达、
 *   unmeasured(当天未测)、unusable(测了但不能用,带原理由)。
 * - 试算条件(框选/剔除/补测)与原始数据分离,保证同一数据 + 同一条件可重现同一对照。
 */

/** 读数状态: ok = 测了且可用(读数可能正好为 0);unmeasured = 当天未测;unusable = 测了但不能用 */
export type ReadingStatus = 'ok' | 'unmeasured' | 'unusable';

/** 一次原始读数记录 */
export interface RawReading {
  /** 跨批次稳定的小格编号 */
  cellId: string;
  status: ReadingStatus;
  /** status=ok 时的读数(允许为 0,表示明确测到 0 株);其余状态为 null */
  value: number | null;
  /** unusable / unmeasured 的原因说明,界面会原样展示并在补测后保留 */
  reason: string | null;
}

/** 小格在某一次采样布置中的几何位置(以样方左下角为原点,单位米) */
export interface CellPlacement {
  cellId: string;
  col: number;
  row: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 该格是否为本批次新增(老批次里没有这个 cellId) */
  isNew: boolean;
  /** 该格是否相对上一批次发生了位移(边界变更);存上一批次的坐标,仅用于虚影展示 */
  movedFrom: { x: number; y: number } | null;
}

/** 一次采样批次(一次来访) */
export interface Batch {
  id: string;
  label: string;
  visitDate: string;
  layoutName: string;
  /** 本批次布置里被取消/移出的小格:cellId -> 上一批次位置(用于虚影,不参与任何计算) */
  removed: Record<string, { x: number; y: number; w: number; h: number }>;
  cells: CellPlacement[];
  readings: RawReading[];
  note: string;
}

export interface Dataset {
  id: string;
  name: string;
  /** 数据版本,分享链接载入时会核对,避免数据漂移导致对不上 */
  version: number;
  cellAreaM2: number;
  unit: string;
  batches: Batch[];
}

/** 临时框选的矩形,数据坐标(米),与缩放无关 */
export interface BoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 框选模式: include=只算框内;exclude=框内全部剔除;none=不启用框选 */
export type BoxMode = 'none' | 'include' | 'exclude';

/** 补测:对原本 unmeasured/unusable 的小格临时给一个读数,原始状态与理由始终保留 */
export interface RemeasureOverride {
  cellId: string;
  value: number;
  note: string;
}

/** 单个批次的全部试算条件(可序列化、可分享) */
export interface BatchFilter {
  boxMode: BoxMode;
  box: BoxRect | null;
  /** 单独勾掉的小格 */
  excludedCellIds: string[];
  /** 补测读数 */
  remeasures: RemeasureOverride[];
}

/** 一整套可分享的筛选条件 */
export interface SharedState {
  datasetId: string;
  datasetVersion: number;
  batchA: string;
  batchB: string;
  filters: Record<string, BatchFilter>;
}

/** 参与计算后的有效小格视图 */
export interface EffectiveCell {
  cellId: string;
  /** 有效读数:原始 ok 值或补测值 */
  value: number;
  areaM2: number;
  /** 该有效值来自补测还是原始读数 */
  source: 'raw' | 'remeasure';
  /** 补测时保留的原始状态与原理由 */
  originalStatus: ReadingStatus;
  originalReason: string | null;
}

export type ExclusionReason =
  | 'unmeasured'
  | 'unusable'
  | 'manual-excluded'
  | 'outside-include-box'
  | 'inside-exclude-box';

export interface ExcludedCell {
  cellId: string;
  reason: ExclusionReason;
  /** 给界面展示的中文说明 */
  reasonText: string;
  originalStatus: ReadingStatus;
  originalReason: string | null;
}

export interface ParticipationBreakdown {
  effective: EffectiveCell[];
  excluded: ExcludedCell[];
  /** 实际参与汇总的面积(平方米) */
  effectiveAreaM2: number;
  /** 本批次布置的全部面积(平方米,不含已移除格) */
  totalLayoutAreaM2: number;
}

export interface BatchStats {
  batchId: string;
  cellCount: number;
  effectiveCount: number;
  sumValue: number;
  /** 单位面积密度,按实际参与面积折算 */
  density: number | null;
  /** 有效格的算术平均值(每格) */
  meanPerCell: number | null;
  zeros: number;
  unmeasured: number;
  unusable: number;
}

/** 共同范围内某格的两侧读数对照 */
export interface CommonCellPair {
  cellId: string;
  valueA: number;
  valueB: number;
  sourceA: 'raw' | 'remeasure';
  sourceB: 'raw' | 'remeasure';
  diff: number;
}

export interface BatchComparison {
  batchAId: string;
  batchBId: string;
  statsA: BatchStats;
  statsB: BatchStats;
  /** 全范围(各自全部有效格)统计 */
  full: {
    statsA: BatchStats;
    statsB: BatchStats;
  };
  /** 共同范围(两侧都有效的同 cellId 小格)统计 */
  common: {
    pairs: CommonCellPair[];
    commonAreaM2: number;
    statsA: BatchStats | null;
    statsB: BatchStats | null;
    /** 只在 A 有效的格(共同范围之外,供展开查看) */
    onlyA: EffectiveCell[];
    onlyB: EffectiveCell[];
  };
}

/** SVG 视口矩形(数据坐标) */
export interface ViewRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 操场步测复核 —— 领域模型
 *
 * 坐标约定（全应用统一）：
 *   Point.x = 东向坐标（米，向右）
 *   Point.y = 北向坐标（米，向上；SVG 渲染时翻转屏幕 y）
 * 方位角 bearing：以正北为 0°，顺时针为正（0=北, 90=东, 180=南, 270=西）。
 *   位移分量：dx = L·sin θ，dy = L·cos θ。
 * 角度输入允许任意实数（如 360、450、-90、-270），几何计算前归一化到 [0,360)，
 * 但记录表同时保留“记录原值 / 累计原值 / 归一化值”，让跨过整圈的转角可读。
 */

export interface Point {
  x: number;
  y: number;
}

/** 一段位移向量（米） */
export interface Vec2 {
  dx: number;
  dy: number;
}

/** 朝向的录入方式：直接给方位角，或相对上一段转一个角 */
export type AngleMode = 'absolute' | 'relative';

/** 一条步测记录中的单段 */
export interface SegmentRecord {
  id: string;
  /** 段名 / 位置备注，如“东直道” */
  name: string;
  angleMode: AngleMode;
  /**
   * 记录的角度输入（度）。
   * absolute：本段方位角（可写 360 表示正北）。
   * relative：相对上一段累计朝向的转角，右转为正、左转为负（可写 270/-90 表示同一转角）。
   * null 表示该字段未录。
   */
  angleInput: number | null;
  /** 步数（步）；null = 未录全 */
  steps: number | null;
  /** 本段采用的平均步长（米/步）；null = 未录全 */
  pace: number | null;
  /** 试调时锁定：锁定段的位移不参与分配、保持不变 */
  locked: boolean;
}

/** 一条完整的操场路线记录 */
export interface RouteRecord {
  id: string;
  /** 内置路线的 key，用于“恢复原始手记” */
  presetKey: string;
  name: string;
  story: string;
  /** 起点（已知坐标，米） */
  origin: Point;
  /** 指定闭合基点（纸上声称应回到 / 应对齐的点） */
  target: Point;
  /**
   * 首段若为 relative 模式时，它之前的基准朝向（度，方位角约定）。
   * 内置路线取 90（开场朝东）或 0（朝北）。
   */
  initialBearing: number;
  /** 新建段时的默认步长 */
  defaultPace: number;
  segments: SegmentRecord[];
}

/** 段字段缺失 / 无效的原因 */
export type MissingField = 'angle' | 'steps' | 'pace' | 'invalid';

/** 计算后、可用于绘图与调整的单段 */
export interface ResolvedSegment {
  id: string;
  index: number;
  name: string;
  angleMode: AngleMode;
  /** 角度输入原值 */
  angleInput: number | null;
  /** 沿相对链累加、未做归一化的累计方位（可能是 450、-90 等）；角度缺失时为 null */
  cumulativeBearing: number | null;
  /** 归一化到 [0,360) 的方位角；无法确定时为 null */
  bearing: number | null;
  /** 累计值相对归一值跨过的整圈数（如累计 360 → 1，累计 -90 → -1） */
  wrapTurns: number;
  /** 距离 = 步数 × 步长；任一缺失或无效时为 null */
  length: number | null;
  /** 该段位移；朝向或长度不可定时为 null */
  displacement: Vec2 | null;
  /** 本段起点（路径上的顶点）；链条被缺录截断后为 null */
  start: Point | null;
  /** 本段终点 */
  end: Point | null;
  /** 是否三项（朝向、步数、步长）都齐全且有效 */
  complete: boolean;
  /** 未录全 / 无效的字段说明 */
  missing: MissingField[];
}

/** 整条路线的几何复核结果 */
export interface RouteModel {
  routeId: string;
  resolved: ResolvedSegment[];
  /** 顶点数组，vertices[i] 为第 i 段起点，vertices[n] 为最后一段终点；不可定位处为 null */
  vertices: (Point | null)[];
  /** 从起点起可连续确定的段数（第一个缺录段的下标） */
  knownPrefixCount: number;
  /** 第一个未录全段的下标；全部录全时为 null */
  firstIncompleteIndex: number | null;
  /** 当前可确定的路径终点（knownPrefix 末端）；连第一段都缺时为 null */
  endpoint: Point | null;
  /** 实测总位移（仅累计可定位段） */
  measuredSum: Vec2;
  /** 指定闭合点相对起点的应有位移 */
  requiredNet: Vec2;
  /** 闭合差向量 e = target - endpoint（从实际终点指向指定闭合点） */
  residual: Vec2 | null;
  /** 闭合差模长（米） */
  residualMagnitude: number | null;
  /** 闭合差向量的方位角（度，0=北顺时针） */
  residualBearing: number | null;
  /** 实际终点相对指定闭合点的向量 E - T（与 residual 反向） */
  endpointRelativeTarget: Vec2 | null;
  /** 所有完整段的长度合计 */
  totalRecordedLength: number;
  /** 所有段是否都录全（此时才能做完整合拢） */
  allComplete: boolean;
}

export type AllocMethod = 'equal' | 'length';

/** 单段在某种分配方案下的调整结果 */
export interface AdjustedSegment {
  id: string;
  index: number;
  name: string;
  locked: boolean;
  /** 是否为可改段（录全且未锁定） */
  editable: boolean;
  /** 原位移 */
  original: Vec2;
  /** 分配权重（equal 时每段 1；length 时为段长） */
  weight: number;
  /** 分到的校正向量 c */
  correction: Vec2;
  /** 修正后位移 d' = d + c（锁定段 c=0） */
  adjusted: Vec2;
  /** 原距离 / 修正后距离 */
  originalLength: number;
  adjustedLength: number;
  /** 原方位 / 修正后方位（归一化） */
  originalBearing: number;
  adjustedBearing: number;
  /** 距离变化（米） */
  lengthDelta: number;
  /** 方位变化（度，取 [-180,180] 的最短转角） */
  bearingDelta: number;
}

export interface AdjustmentResult {
  method: AllocMethod;
  /** 方案是否可执行（路线录全且至少有一个可改段） */
  feasible: boolean;
  /** 不可执行 / 无法合拢的原因（面向课堂的中文说明） */
  blockReason: string | null;
  /** 需要消去的闭合差 e */
  residual: Vec2;
  residualMagnitude: number;
  segments: AdjustedSegment[];
  /** 修正后顶点 */
  vertices: Point[];
  /** 修正后终点 */
  endpoint: Point;
  /** 分配后剩余差值（理论上 ≈ 0） */
  remaining: Vec2;
  remainingMagnitude: number;
  /** 可改段数量 */
  editableCount: number;
  /** 可改段长度合计（比例法分母） */
  editableLengthTotal: number;
}

/** 从调整表 CSV 读回的位移覆盖层 */
export interface ImportedTable {
  fileName: string;
  importedAt: string;
  /** 按表中行顺序读到的逐段修正位移（已按段 id 匹配到记录） */
  rows: ImportedRow[];
  /** 用表中位移重新累加得到的终点 */
  rebuiltEndpoint: Point;
  /** 重加终点相对指定基点的差 e = target - rebuilt */
  residual: Vec2;
  residualMagnitude: number;
  matchedCount: number;
  /** CSV 中数据行总数 */
  rowCount: number;
  /** 解析警告（表头缺失、未匹配等） */
  warnings: string[];
}

export interface ImportedRow {
  segmentId: string;
  segmentName: string;
  dx: number;
  dy: number;
}

export interface LayerVisibility {
  grid: boolean;
  hand: boolean;
  adjusted: boolean;
  residual: boolean;
  imported: boolean;
  labels: boolean;
}

export type ThemeMode = 'light' | 'dark';

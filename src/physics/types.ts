// 挂框静力学模型的类型定义。
// 坐标约定：世界坐标 x 向右、y 向下（与 SVG 正视图一致），单位统一为「练习单位 u」；
// 力的单位统一为「练习力单位 F」（画框重量 W 由用户给定，样例取 W = 10）。

export interface Vec {
  x: number;
  y: number;
}

export type Mode = 'single' | 'double';

/** 虚构画框：几何中心 C、转角（SVG 顺时针为正，度）、重心相对几何中心的局部偏移。 */
export interface FrameSpec {
  width: number;
  height: number;
  center: Vec;
  angleDeg: number;
  /** 重心 G = C + R(angleDeg) * comOffset（框体局部坐标，y 沿框向下）。 */
  comOffset: Vec;
  /** 背面接线点距框左右边缘的内缩量。 */
  anchorInsetX: number;
  /** 背面接线点距框顶边的内缩量。 */
  anchorInsetTop: number;
  /** 画框总重 W（练习力单位）。 */
  weight: number;
}

/** 墙面支点：single 模式只用 single；double 模式用 left / right。 */
export interface SupportSet {
  single: Vec;
  left: Vec;
  right: Vec;
}

/**
 * 挂线长度设置：总长 total，左头分配长度 leftLen，右头 = total - leftLen。
 * 对单点挂法，这是同一根线在 P 两侧的两段长度；
 * 对两点挂法，这是左右两根挂线各自的长度（总长为两者之和）。
 */
export interface WireSettings {
  total: number;
  leftLen: number;
}

/** 可保存 / 可打开的完整案例。 */
export interface CaseState {
  format: 'hangframe-case';
  version: 1;
  mode: Mode;
  frame: FrameSpec;
  supports: SupportSet;
  wire: WireSettings;
}

/** 「调整前」对照快照：只保留框体姿态与重心偏移，用于画残影。 */
export interface GhostPose {
  center: Vec;
  angleDeg: number;
  comOffset: Vec;
  label: string;
}

export type LegId = 'L' | 'R';

/** 墙面支点在 SupportSet 中的键。 */
export type PivotKey = keyof SupportSet;

export type ReachState = 'taut' | 'short';

export interface LegGeometry {
  id: LegId;
  /** 框背接线点（世界坐标）。 */
  anchor: Vec;
  /** 对应墙面支点（世界坐标）。 */
  support: Vec;
  /** 当前姿态下两点直线跨距 d。 */
  span: number;
  /** 该头设置的挂线长度 ℓ。 */
  length: number;
  /** ℓ - d：>0 表示有余量（理想模型仍按直线受力，余量仅作记录）。 */
  surplus: number;
  /** 单位方向向量，沿接线点 -> 支点（即绳对框的拉力方向）。 */
  dir: Vec;
  /** 相对「竖直向上」的偏角（度）：正 = 偏向右侧。 */
  tiltFromUpDeg: number;
  reach: ReachState;
  /** ℓ < d 时，从接线点沿方向量 ℓ 得到的线头位置（够不到支点）。 */
  stubEnd: Vec;
  /** 缺口长度 d - ℓ（仅 short）。 */
  gap: number;
}

export type BalanceVerdict = 'balanced' | 'marginal' | 'unbalanced' | 'invalid';

export interface LegReading extends LegGeometry {
  /** 该段是否已绷上并参与受力。 */
  engaged: boolean;
  /** 绳张力 T（练习力单位）；无法由两力平衡解出时为 null。 */
  tension: number | null;
  /** 绳对框的作用力 T·dir。 */
  forceOnFrame: Vec | null;
  /** 绳对墙面支点的作用力（与对框的力反向）。 */
  forceOnWall: Vec | null;
  /** 支点受到的竖向负担（向下为正）。 */
  verticalBurden: number | null;
  /** 支点受到的水平负担（向右为正）。 */
  horizontalBurden: number | null;
}

export interface PivotReading {
  key: 'single' | 'left' | 'right';
  label: string;
  pos: Vec;
  legs: LegId[];
  vertical: number;
  horizontal: number;
}

export interface Analysis {
  mode: Mode;
  legs: Record<LegId, LegReading>;
  pivots: PivotReading[];
  com: Vec;
  /** 支点水平有效范围 [minX, maxX]（单点模式退化为一条竖线）。 */
  rangeMinX: number;
  rangeMaxX: number;
  comInRange: boolean;
  /** 左右两段挂线（弦）是否proper相交。 */
  crossed: boolean;
  crossPoint: Vec | null;
  /** 两绳联立解出的张力（无论是否满足力矩）；单段或平行退化时可能走另一分支。 */
  tensions: Record<LegId, number | null>;
  /** 关于重心 G 的合力矩 M_G（练习力·u）。 */
  torque: number;
  /** 当前角度距最近平衡角的估计差（度）；找不到根时为 null。 */
  angleErrorDeg: number | null;
  /** 自动找平建议角度（度）；无解时为 null。 */
  suggestedAngleDeg: number | null;
  verdict: BalanceVerdict;
  reasons: string[];
  /** 平衡读数是否允许展示（交叉 / 重心越界时为 false：旧读数作废）。 */
  readingsValid: boolean;
}

export const VIEW = { minX: 0, minY: 0, width: 160, height: 120 } as const;
export const UNIT = 'u';
export const FORCE_UNIT = 'F';

/** 几何 / 判定容差。 */
export const EPS = 1e-9;
/** 重心投影允许超出支点水平范围的视觉/判定余量（u）。 */
export const RANGE_TOL = 0.75;
/** 力矩判定阈值（练习力·u）：W=10、典型力臂 40u 时，0.02 约对应 0.05°。 */
export const TORQUE_TOL = 0.05;
/** 「接近平衡」的角度窗口（度）。 */
export const MARGINAL_ANGLE_DEG = 1.2;

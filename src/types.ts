// 接板的静态数据模型与分析结果类型

/** 元件种类 */
export type NodeKind = 'source' | 'outlet' | 'junction' | 'valve' | 'check';

/** 普通开关阀的状态 */
export type ValveState = 'open' | 'closed';

export interface BoardNode {
  id: string;
  kind: NodeKind;
  /** 显示名，如 高区水源 / 出口A / 阀V1 / 单向阀C1 */
  label: string;
  /** 画布坐标（SVG 像素） */
  x: number;
  y: number;
  /** 水源专属：颜色标识 */
  sourceColor?: string;
  /** 单向阀专属：允许流动的方向 [from, to]，值必须是该阀在边上的实际相邻节点 id */
  checkDir?: [string, string];
}

export interface BoardEdge {
  id: string;
  a: string;
  b: string;
  /** 折线路由（不含两端节点坐标），用于正交布管 */
  waypoints?: { x: number; y: number }[];
}

export interface BoardDef {
  id: string;
  name: string;
  description: string;
  nodes: BoardNode[];
  edges: BoardEdge[];
  /** 推荐练习场景（阀位快照 + 检修任务） */
  presets: BoardPreset[];
}

export interface BoardPreset {
  id: string;
  title: string;
  /** 该场景下各阀的初始状态，未列出的阀默认 open */
  valves: Record<string, ValveState>;
  /** 给学生的任务说明 */
  brief: string;
}

/** 一条阀位记录 */
export interface ValveStates {
  [valveId: string]: ValveState;
}

/** 阻断原因分类 */
export type BlockKind =
  | 'closed-valve'
  | 'reversed-check'
  | 'no-wiring'
  | 'constraint-conflict';

export interface BlockReason {
  kind: BlockKind;
  /** 对应的阀/单向阀/出口节点 id（no-wiring 时为出口自身） */
  nodeId: string;
  label: string;
  detail: string;
}

/** 一条简单路径（节点 id 序列，从水源到出口） */
export type NodePath = string[];

export interface OutletAnalysis {
  outletId: string;
  /** 实际能通到的水源 id（已去重，环路不产生新水源） */
  reachableSources: string[];
  /** 每个可达水源对应的全部简单路径 */
  paths: { sourceId: string; paths: NodePath[] }[];
  /** 走不通时的阻断原因（按类别去重） */
  blocks: BlockReason[];
}

export interface BoardAnalysis {
  outlets: Record<string, OutletAnalysis>;
}

/** 检修求解器给出的单条可试改动 */
export interface RepairSuggestion {
  /** 需要拨动的阀及目标状态 */
  changes: { valveId: string; label: string; to: ValveState }[];
  /** 改动后目标出口可达的水源 */
  sources: string[];
  /** 改动后仍保持隔离的出口 */
  keptIsolated: string[];
}

export interface RepairResult {
  ok: boolean;
  suggestions: RepairSuggestion[];
  /** 无解时，说明被哪些条件卡住 */
  reasons: BlockReason[];
}

/** 单个出口在两快照之间的供水变化 */
export type DiffStatus = 'same' | 'source-changed' | 'path-added' | 'gained' | 'lost' | 'still-dry';

export interface OutletDiff {
  outletId: string;
  status: DiffStatus;
  beforeSources: string[];
  afterSources: string[];
  /** 新增的路径条数（仅路径增多、水源不变时用于说明） */
  addedPathCount: number;
}

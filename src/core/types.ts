// 领域类型定义。
// 关键口径：所有读数在内部统一存为「整数微米」，判定只比较整数，
// 页面上的 mm / inch 显示只是格式化结果，舍入永远不参与判定。

export type Unit = 'mm' | 'in';

export type Verdict = 'pass' | 'fail' | 'missing' | 'stale';

/** 测点（归属于某个窗框编号） */
export interface PointDef {
  pointId: string;
  frameId: string;
  model: string;
  /** 测点名称，如「上框左角缝隙」 */
  name: string;
  unit: Unit;
  /** 公称值（整数微米） */
  nominalUm: number;
  /** 适用的公差组 key */
  toleranceKey: string;
}

/** 公差集：限值同样以整数微米表示，上下限含端点 */
export interface ToleranceSet {
  id: string;
  version: number;
  label: string;
  /** 按 toleranceKey 分组的上下限（整数微米，含端点） */
  limits: Record<string, { lowerUm: number; upperUm: number }>;
  active: boolean;
  createdAt: number;
  voidedAt: number | null;
}

/** 单条测量读数状态 */
export interface PointState {
  pointId: string;
  /** null = 缺测 */
  readingUm: number | null;
  unit: Unit;
  /** 手工说明（草稿/已保存分开存，见 store） */
  note: string;
  /** 更正前读数（整数微米），未更正过为 null */
  previousReadingUm: number | null;
  correctedAt: number | null;
  /** 当前判定所依据的公差集 id；null 表示尚无判定 */
  verdictToleranceId: string | null;
  verdict: Verdict;
  /** 该判定来自哪次整批运行（单条即时判定为 null） */
  batchRunId: string | null;
  /** 判定时读数的快照；与当前读数不一致即判定过期 */
  verdictReadingSnapshot: number | null;
}

export interface Frame {
  frameId: string;
  model: string;
  points: string[]; // pointId 列表
}

export interface JobData {
  jobId: string;
  points: PointDef[];
  frames: Frame[];
}

/** 整批判定运行记录 */
export interface BatchRun {
  runId: string;
  toleranceId: string;
  toleranceVersion: number;
  startedAt: number;
  finishedAt: number;
  /** 运行发起时的读数快照（pointId -> 微米），用于过期识别 */
  readingSnapshot: Map<string, number | null>;
  status: 'running' | 'done' | 'superseded';
}

/** 已确认报告（不可变；确认后公差作废也仍可打开核对） */
export interface ConfirmedReport {
  reportId: string;
  jobId: string;
  toleranceId: string;
  toleranceLabel: string;
  toleranceVersion: number;
  confirmedAt: number;
  superseded: boolean;
  entries: Array<{
    pointId: string;
    frameId: string;
    name: string;
    unit: Unit;
    readingUm: number | null;
    verdict: Verdict;
    note: string;
    /** 公称值与限值快照，报告自包含，不依赖后来的公差表 */
    nominalUm: number;
    lowerUm: number;
    upperUm: number;
  }>;
  summary: { pass: number; fail: number; missing: number; total: number };
}

/** 手工改动撤销条目：一次只撤一次手工改动 */
export interface UndoEntry {
  id: number;
  pointId: string;
  kind: 'reading' | 'note';
  beforeReadingUm: number | null;
  beforeNote: string;
  afterReadingUm: number | null;
  afterNote: string;
  at: number;
}

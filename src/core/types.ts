// 领域模型：成批校准记录 + 记录之间的类型化关系边。
// 注意：稳定标识只有 CalibrationRecord.id（canonical）。
// name / legacyCode 都是展示与搜索字段，永远不得作为选择或路由的键。

export type RecordStatus = 'valid' | 'due-soon' | 'expired' | 'revised';
export type RecordResult = 'pass' | 'conditional' | 'fail';

export interface CalibrationRecord {
  /** 稳定主键，形如 CAL-000013；全局唯一、跨会话不变 */
  id: string;
  /** 旧系统编号 / 近似标识，仅用于搜索匹配与展示 */
  legacyCode: string;
  /** 展示名；同一台仪器的多次校准完全同名（身份陷阱） */
  name: string;
  item: string;
  unit: string;
  instrumentId: string;
  instrumentSerial: string;
  instrumentModel: string;
  batchId: string;
  organization: string;
  operator: string;
  calibratedAt: string;
  validUntil: string;
  status: RecordStatus;
  result: RecordResult;
  certificateNo: string;
}

/** 四种关系：每一条边对应其中一种 */
export type RelationTypeId =
  | 'traceable-to'
  | 'recalibrates'
  | 'revision-of'
  | 'shares-standard';

export interface RelationTypeMeta {
  id: RelationTypeId;
  label: string;
  /** 是否有方向（箭头画在 target 端） */
  directed: boolean;
  /** Canvas 线型二次编码（色盲/打印/灰度场景下不靠颜色区分） */
  dash: number[];
  /** 浅色主题下的分类色（dataviz 校验过的固定色槽，按固定顺序分配） */
  colorLight: string;
  /** 深色主题下的同色相步进 */
  colorDark: string;
  description: string;
}

export interface RelationEdge {
  id: string;
  source: string;
  target: string;
  type: RelationTypeId;
  note?: string;
}

export interface DatasetTraps {
  sameNameDisplayName: string;
  sameNameIds: string[];
  sameNamePickA: string;
  sameNamePickB: string;
  nearIdPairs: [string, string][];
  focus: string;
  batchHubOfFocus: string;
}

export interface RecordsPayload {
  format: string;
  seed: number;
  count: number;
  generatedFor: string;
  traps: DatasetTraps;
  records: CalibrationRecord[];
}

export interface RelationsPayload {
  format: string;
  seed: number;
  nodeCount: number;
  edgeCount: number;
  relationTypes: Array<{ id: RelationTypeId; label: string; directed: boolean }>;
  edges: RelationEdge[];
}

export type StatusFilter = 'all' | RecordStatus;
export type ResultFilter = 'all' | RecordResult;

export interface FilterCriteria {
  query: string;
  status: StatusFilter;
  batch: string; // 'all' 或 batchId
}

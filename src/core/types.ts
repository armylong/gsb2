// 核心领域模型：口述史年表
// 设计原则：所有时间信息都保留"原始精度"，绝不把模糊日期悄悄落成确定的一天。

/** 部分日期：未提供的字段保持 undefined，例如 { year: 1928 } 表示只知道年份 */
export interface PartialDate {
  year: number;
  month?: number; // 1-12
  day?: number; // 1-31
}

/** 三种纪年写法 */
export type DatingKind = 'exact' | 'range' | 'order';

/** 事件自带的（资料直接给出的）纪年信息 */
export type Dating =
  | { kind: 'exact'; date: PartialDate }
  | { kind: 'range'; start: PartialDate; end: PartialDate }
  | { kind: 'order'; note?: string };

/** 资料中的事件摘录（资料可提及多个事件） */
export interface EventCitation {
  eventId: string;
  /** 摘录原文 */
  quote: string;
  /** 该资料对这一事件的纪年说法（可为 undefined = 资料只提到先后，没给日期） */
  dating?: Dating;
}

/** 资料：一次访谈、一封书信、一页搬家记录等 */
export interface Source {
  id: string;
  title: string;
  kind: '访谈' | '书信' | '档案' | '日记';
  informant: string; // 受访者 / 作者（假资料用化名）
  text: string;
  citations: EventCitation[];
}

export interface ChronicleEvent {
  id: string;
  title: string;
  people: string[];
  /** 手工确认：确认后的事件不被资料编辑直接覆盖 */
  confirmed: boolean;
  /** 工作纪年（初始取自主要资料，始终保留原始精度） */
  dating: Dating;
  /** 主要依据资料 */
  sourceIds: string[];
  note?: string;
}

/** 先后关系：before 早于 after（严格早于） */
export interface Relation {
  id: string;
  before: string;
  after: string;
  sourceId?: string;
  note?: string;
}

export interface ChronicleState {
  events: ChronicleEvent[];
  sources: Source[];
  relations: Relation[];
  /** 用户在时间线上选中的事件（导出/读回需要保留） */
  selectedIds: string[];
}

/** 关系图分析结果中的单个事件视图 */
export interface EventAnalysis {
  id: string;
  /** 固有下界/上界（序数日，来自事件自身纪年的保守展开） */
  intrinsicLow: number | null;
  intrinsicHigh: number | null;
  /** 传播后的有效下界/上界；null 表示没有任何锚点能约束这一侧 */
  derivedLow: number | null;
  derivedHigh: number | null;
  /** 收紧当前有效边界的关系（用于 UI 展示"谁收紧了范围"） */
  lowFromRelations: string[];
  highFromRelations: string[];
  /** 是否处于矛盾中（环或上下界颠倒） */
  inCycle: boolean;
  /** 自身区间是否已不相容（下界 > 上界） */
  infeasible: boolean;
}

export interface RelationAnalysis {
  byId: Record<string, EventAnalysis>;
  /** 所有有向环（每个环是事件 id 序列，首尾相接） */
  cycles: string[][];
}

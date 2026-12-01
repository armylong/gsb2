// 讲义编号校对台的核心数据模型。
// 设计要点：
// - 每一处引用中的每一条资料都是一个稳定的 CiteItem（有全局稳定 id），
//   移动引用、合并书目都围绕这些稳定 id 工作。
// - CiteItem.refId 始终指向“作者最初引用的书目 id”；合并通过 MergeRecord
//   推导别名（mergedId -> survivorId）实现，撤回合并时来源自然还原。

export type RefId = string;
export type ItemId = string;
export type GroupId = string;
export type SectionId = string;
export type ParagraphId = string;

/** 末尾资料表里的一条书目（虚构数据）。 */
export interface RefEntry {
  id: RefId;
  title: string;
  author: string;
  publisher: string;
  year: string;
  /** 版次，例如 “第2版”“第3版（修订版）”“第1版（油印本）”。同名不同版靠它区分。 */
  edition: string;
  isbn?: string;
  note?: string;
}

/** 同一处引用组里的一条引用实例。 */
export interface CiteItem {
  id: ItemId;
  /** 原始指向的书目 id；合并别名不改写它。 */
  refId: RefId;
}

/** 一处引用：同一位置可以引多条资料，渲染为同一个方括号标记。 */
export interface CiteGroup {
  kind: 'cite';
  id: GroupId;
  items: CiteItem[];
}

export interface TextSegment {
  kind: 'text';
  id: string;
  text: string;
}

export type Segment = TextSegment | CiteGroup;

export interface Paragraph {
  id: ParagraphId;
  segments: Segment[];
}

export interface Section {
  id: SectionId;
  title: string;
  /** 暂时隐藏：不参与主稿编号与资料表，但内容仍保留、可展开查看。 */
  hidden: boolean;
  paragraphs: Paragraph[];
}

/** 一次已确认的书目合并；别名由 merges 顺序推导，删除该记录即撤回。 */
export interface MergeRecord {
  id: string;
  at: number;
  /** 保留下来的条目。 */
  survivorId: RefId;
  /** 被并入、从资料表移除的条目。 */
  mergedId: RefId;
  survivorSnapshot: RefEntry;
  mergedSnapshot: RefEntry;
  /** 合并时被影响的引用实例数量（预览弹窗里逐项列出）。 */
  affectedItemIds: ItemId[];
  /** 被合并条目在 refs 数组中的位置，撤回时按此插回。 */
  mergedIndex: number;
}

export interface DocState {
  sections: Section[];
  /** 当前在末尾资料表中的条目（被合并的条目不在其中）。 */
  refs: RefEntry[];
  /** 已删除资料的墓碑记录，仅用于断链提示与“恢复”。 */
  deletedRefs: RefEntry[];
  merges: MergeRecord[];
  /** 生成新 id 用的自增序号。 */
  seq: number;
}

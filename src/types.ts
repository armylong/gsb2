/** 三段可刻字的位置 */
export type SegmentKey = 'title' | 'signature' | 'ring';

/** 段内对齐方式（外圈沿弧居中，无对齐概念，不使用此值） */
export type Align = 'left' | 'center' | 'right';

export interface Segment {
  /** 段文本，换行用 \n 表示；允许空串（该段缺失/未刻） */
  text: string;
  align: Align;
}

/** 一枚章面的完整刻字内容 */
export type ProofData = Record<SegmentKey, Segment>;

/** 两种章面：常规边 / 窄边（窄边可刻容量更小） */
export type Variant = 'standard' | 'narrow';

export interface NamedVersion {
  id: string;
  /** 明确命名的校样版本名，例如「送审一稿」 */
  name: string;
  createdAt: number;
  updatedAt: number;
  proof: ProofData;
}

/** localStorage 持久化结构 */
export interface PersistedState {
  /** 当前草稿（自动保存） */
  draft: ProofData;
  /** 草稿最近一次落盘时间 */
  draftSavedAt: number;
  /** 草稿最近一次与命名校样一致时，那份校样的 id */
  lastSavedVersionId: string | null;
  /** 保存命名校样那一刻的快照，用于判断草稿是否有未保存编辑 */
  savedSnapshot: ProofData | null;
  /** 关闭/离开页面时是否存在未保存编辑 */
  closedWithUnsaved: boolean;
  versions: NamedVersion[];
}

export const SEGMENT_KEYS: SegmentKey[] = ['title', 'signature', 'ring'];

export const SEGMENT_LABEL: Record<SegmentKey, string> = {
  title: '标题',
  signature: '署名',
  ring: '外圈',
};

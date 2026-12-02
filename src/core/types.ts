/**
 * 领域模型：剧本稿件、段落、读音标注、待确认问题、同事建议标法。
 *
 * 偏移量约定：所有 start/end 都是 JavaScript 字符串的 UTF-16 码元偏移，
 * 与 HTMLTextAreaElement.selectionStart / selectionEnd 完全一致。
 * 组合字符（如 e + U+0301）各自占一个码元，选区与 diff 都按码元对齐，
 * 展示层再按字素簇（grapheme）计数「覆盖了哪几字」。
 */

export type ParagraphKind = 'cast' | 'dialogue' | 'narration' | 'scene'

export interface Annotation {
  id: string
  /** 选区起点（UTF-16，含） */
  start: number
  /** 选区终点（UTF-16，不含） */
  end: number
  /** 当前文本中 [start,end) 的内容，随重映射更新 */
  cover: string
  /** 第一次标注时覆盖的原文，用于跟字与问题溯源 */
  origin: string
  /** 读音，例如 "Lín Dàiyù" / "ˈælɪs" */
  reading: string
  createdAt: number
  updatedAt: number
  /** 采用某份同事标法时记录来源 */
  proposalId?: string
}

/** 原文中被删掉/替换掉、无法继续跟随的标注残档 */
export interface Orphan {
  id: string
  reading: string
  /** 标注最初覆盖的整段原文 */
  origin: string
  /** 实际丢失的片段（被删/被替换的字） */
  lost: string
  /** 带【丢失字】标记的旧文上下文 */
  context: string
  /** 当前文本里离丢失位置最近的幸存片段，用于定位 */
  hint: string
  hintStart: number
  hintEnd: number
  createdAt: number
}

export type ProblemReason = 'deleted' | 'replaced'

export interface Problem {
  id: string
  docId: string
  paragraphId: string
  /** 受影响的原始标注 id（部分丢失时该标注仍在 annotations 中） */
  annotationId: string
  /** 整条丢失时对应的 orphan id */
  orphanId?: string
  reading: string
  lostText: string
  reason: ProblemReason
  /** 人类可读的上下文，如「…后院的灯坏了【黛玉】…」 */
  context: string
  hint: string
  hintStart: number
  hintEnd: number
  status: 'open' | 'resolved'
  createdAt: number
  resolvedAt?: number
}

/** 同事建议里的一条标注（锚点 + 基准文本偏移） */
export interface ProposalItem {
  id: string
  anchor: string
  start: number
  end: number
  cover: string
  reading: string
}

export interface Proposal {
  id: string
  author: string
  title: string
  note: string
  /** 建议生成时段落的原文，偏移基于它 */
  baseText: string
  createdAt: number
  items: ProposalItem[]
}

export interface Paragraph {
  id: string
  kind: ParagraphKind
  /** 卡片标题里的位置说明，如「第一幕 · 台词 3」「角色名单」 */
  label: string
  text: string
  annotations: Annotation[]
  orphans: Orphan[]
  proposals: Proposal[]
  /** 当前采用的建议标法 id（仅标记来源，实际标注在 annotations 里） */
  adoptedProposalId: string | null
}

export interface ScriptDoc {
  id: string
  title: string
  subtitle: string
  paragraphs: Paragraph[]
}

export type PreviewSource = 'mine' | `proposal:${string}`

export interface UiState {
  activeDocId: string
  activeParagraphId: string | null
  previewSource: PreviewSource
  problemDrawerOpen: boolean
  showReadings: boolean
}

export interface MarkDraft {
  docId: string
  paragraphId: string
  start: number
  end: number
  selected: string
  /** 浮层锚点（选区中点/顶/底，视口绝对坐标）；floating 时忽略 */
  left: number
  top: number
  bottom?: number
  /** 从问题列表发起重标时，预填读音并关联问题 */
  problemId?: string
  orphanId?: string
  prefillReading?: string
  /** 编辑已有标注的读音（铅笔按钮） */
  editAnnId?: string
  /** 由问题列表发起、没有选区坐标时使用居中浮层 */
  floating?: boolean
}

export interface ToastItem {
  id: number
  kind: 'info' | 'success' | 'warn' | 'error'
  text: string
}

/** 持久化到 localStorage 的完整状态 */
export interface PersistedState {
  version: 1
  savedAt: number
  docs: ScriptDoc[]
  problems: Problem[]
  ui: UiState
}

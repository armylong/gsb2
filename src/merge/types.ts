/**
 * 合并练习的核心数据模型。
 * 每个练习（Exercise）是一个内置的假仓库快照：共同版本 base + 两个分支 ours/theirs。
 * 段落是最小合并单位，带稳定 id，三方都靠 id 对齐，避免按文本模糊匹配。
 */

/** 一个段落（假文档的最小单位） */
export interface Para {
  /** 稳定标识：base 中诞生的段落 id 在三方里保持一致；新增段落带 NEW- 前缀 */
  id: string
  text: string
}

/** 一个假仓库文件的三方快照 */
export interface ThreeWayDoc {
  base: Para[]
  ours: Para[]
  theirs: Para[]
}

/** 一个内置合并练习 */
export interface Exercise {
  id: string
  title: string
  description: string
  /** 模拟的假仓库名 */
  repo: string
  /** 共同版本的展示名（如 merge-base） */
  baseLabel: string
  /** 两个分支的展示名 */
  oursLabel: string
  theirsLabel: string
  fileName: string
  doc: ThreeWayDoc
  /**
   * 目标分支“又加了改动”后的新版本（用于演示决定过期重审）。
   * 不填表示该练习没有后续版本。
   */
  followup?: {
    /** 新版本提示语 */
    note: string
    /** 变化的是哪一侧（目标分支） */
    side: 'ours' | 'theirs'
    doc: ThreeWayDoc
  }
}

/** 冲突类型，对应教学里需要新人识别的几种场景 */
export type ConflictKind =
  /** 两边都改了同一段且结果不一致 */
  | 'modify-modify'
  /** 一边删段、另一边改段 */
  | 'delete-modify'
  /** 两边在同一位置各自新增了不同段落（相邻位置新增则自动合并，不进这里） */
  | 'insert-clash'

/** 自动合并块里具体发生了什么（用于在 UI 上向新人解释） */
export type AutoReason =
  /** 三方一致，未改动 */
  | 'unchanged'
  /** 仅 ours 修改 */
  | 'ours-modified'
  /** 仅 theirs 修改 */
  | 'theirs-modified'
  /** 仅 ours 删除 */
  | 'ours-deleted'
  /** 仅 theirs 删除 */
  | 'theirs-deleted'
  /** 一边删除、另一边没动 → 接受删除 */
  | 'delete-clean'
  /** 两边做了完全相同的修改 → 去重保留一份 */
  | 'same-change-both'
  /** 仅 ours 新增 */
  | 'ours-inserted'
  /** 仅 theirs 新增 */
  | 'theirs-inserted'
  /** 两边在同一锚点新增，但内容一致 → 去重保留一份 */
  | 'insert-same-both'
  /** 两边在相邻位置各自新增（锚点不同）→ 顺序拼合，无需人工判断 */
  | 'insert-adjacent'

/** 自动合并完成、无需人工处理的块 */
export interface AutoBlock {
  kind: 'auto'
  /** 块在整个合并结果中的稳定 id */
  blockId: string
  reason: AutoReason
  /** 最终进入合并稿的段落（删除类场景为空数组） */
  paras: Para[]
  /** 该块涉及到的来源段落 id，便于在“对比来源”时高亮 */
  sourceIds: string[]
}

/** 需要人工判断的冲突块 */
export interface ConflictBlock {
  kind: 'conflict'
  blockId: string
  conflict: ConflictKind
  /** 共同版本里的原段落；纯新增冲突时为空数组 */
  baseParas: Para[]
  /** ours 一侧的相关段落（删除时为空数组） */
  oursParas: Para[]
  /** theirs 一侧的相关段落（删除时为空数组） */
  theirsParas: Para[]
  /** ours 是否选择了删除（delete-modify 场景用） */
  oursDeleted: boolean
  theirsDeleted: boolean
}

export type MergeBlock = AutoBlock | ConflictBlock

/** 人工对某个冲突块做出的选择 */
export type ResolutionChoice = 'ours' | 'theirs' | 'manual'

/** 一条已保存的决定（按 blockId 关联，并带快照用于过期判断） */
export interface Resolution {
  blockId: string
  choice: ResolutionChoice
  /** 决定时手工编辑/最终采用的全文（段落文本数组） */
  texts: string[]
  /** 做决定时冲突三方的文本快照，用来判断目标分支追加改动后是否过期 */
  snapshot: {
    base: string[]
    ours: string[]
    theirs: string[]
  }
  /** 重新合并时若发现快照与当前冲突不一致，标记为过期，需要重审 */
  stale?: boolean
}

/** 分支相对共同版本的逐段改动 */
export interface DiffEntry {
  paraId: string
  type: 'unchanged' | 'modified' | 'deleted' | 'added'
  base: Para | null
  side: Para | null
}

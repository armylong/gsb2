// 全局领域模型：机器、主题、版本、卡片、配图、离线保存记录

/** 配图依赖（逻辑 id 全局唯一，两个主题共用同一张图时引用同一个 id） */
export interface AssetRef {
  id: string
  url: string
  /** 模拟的文件体积，仅用于界面展示，实际以存入 IndexedDB 的 Blob 大小为准 */
  declaredSize: number
  label: string
}

/** 说明正文里的一张卡片，id 是跨版本的滚动锚点 */
export interface GuideCard {
  id: string
  title: string
  /** 每个数组元素是一段 */
  paragraphs: string[]
  imageIds?: string[]
  /** v2 由 v1 的哪张卡拆出来的，用于换版后恢复阅读位置 */
  splitFrom?: string
}

export interface GuideVersion {
  themeId: string
  version: 1 | 2
  publishedAt: string
  releaseNote: string
  cards: GuideCard[]
  assets: AssetRef[]
}

export interface Theme {
  id: string
  machine: string
  topic: string
  summary: string
  versions: GuideVersion[]
}

/** 一次失败的依赖下载 */
export interface MissingFile {
  id: string
  url: string
  reason: string
}

/** IndexedDB 中一条「主题 × 版本」离线记录 */
export interface SavedRecord {
  themeId: string
  version: number
  savedAt: number
  /** true = 正文与全部配图齐全；false = 半成品，只保存了已收到的部分 */
  complete: boolean
  /** 完整清单快照，断网后靠它渲染正文 */
  manifest: GuideVersion
  assets: Record<string, { size: number; type: string; url: string }>
  missing: MissingFile[]
}

export type SaveStatus = 'complete' | 'interrupted' | 'failed'

export interface SaveResult {
  status: SaveStatus
  themeId: string
  version: number
  /** 直接命中 IndexedDB、没有重新下载的配图数 */
  cacheHits: number
  downloaded: number
  missing: MissingFile[]
}

export interface ReadingPosition {
  cardId: string
  cardTitle: string
  /** 相对卡片顶部的滚动偏移（px） */
  offset: number
  updatedAt: number
}

/** 清理预览：哪些会删、哪些因为别处还在用而保留 */
export interface CleanupPreview {
  themeId: string
  version: number
  toDelete: { id: string; size: number; url: string }[]
  retained: { id: string; size: number; url: string; usedBy: string[] }[]
  bytesFreed: number
}

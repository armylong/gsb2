// 所有类型均服务于本地演示，字段命名面向「石刻拓片登记」场景。

/** 来源馆藏标识（虚构） */
export type SourceId = 'jia' | 'yi' | 'bing'

export interface SourceInfo {
  id: SourceId
  name: string
  short: string
}

/** 一条题字候选：可能含缺字 □，并可能存在两种读法 */
export interface Inscription {
  /** 主读法，□ 表示缺字（一个 □ 代表一个缺字位置） */
  text: string
  /** 第二种读法（异读），没有则省略 */
  altText?: string
  /** 异读说明，例如异读与主读法分歧的原因 */
  altNote?: string
}

/** 同一拓片在某个来源里的登记版本 */
export interface SourceVersion {
  source: SourceId
  /** 该来源自己的登记编号（虚构） */
  catalogNo: string
  /** 该来源登记的标题，可能只有半句 */
  title: string
  inscriptions: Inscription[]
  /** 该来源版本独有的备注 */
  note?: string
}

/**
 * 一条拓片记录。
 * - 两个来源且 relation = merged：经考订确认是同一件，列表合并展示，可切换来源版字段
 * - 两个来源且 relation = uncertain：可能是同件但未确认，结果里分别保留
 * - 单来源：普通记录
 */
export interface Rubbing {
  id: string
  era: string
  siteId: string
  relation: 'single' | 'merged' | 'uncertain'
  versions: SourceVersion[]
  /** 考订/登记备注 */
  note?: string
}

export interface Site {
  id: string
  /** 地点名（存在同名地点，靠 region 区分） */
  name: string
  region: string
  note?: string
}

/** 当前查找条件 */
export interface Filters {
  /** 题字关键词，可含 □ 作为缺字通配 */
  text: string
  eras: string[]
  sites: string[]
}

/** 一次文本命中的解释（用哪种读法、命中哪一段） */
export interface TextHit {
  /** 命中的字段：题字主读法 / 题字异读 / 登记标题 */
  field: 'inscription' | 'altInscription' | 'title'
  /** 命中的原文 */
  sourceText: string
  /** 命中文本在原文中的字符区间（用于高亮），□ 也算一个字符 */
  start: number
  end: number
  /** 命中所依据的查询词 */
  query: string
  /** 异读说明（仅 field = altInscription 时有值） */
  altNote?: string
  /** 来源编号，说明是哪个来源版的字段命中的 */
  source: SourceId
  catalogNo: string
}

/** 列表行：合并组是一行；未确认配对各自成行 */
export interface RubbingRow {
  /** merged 组用 rubbing.id；uncertain/single 用 `rubbing.id/version.source` */
  rowId: string
  rubbing: Rubbing
  /** 单来源或 uncertain 行对应的版本；merged 行为 null（可切换） */
  pinnedVersion: SourceVersion | null
  hits: TextHit[]
}

export type PageStatus = 'idle' | 'loading' | 'error' | 'done'

export interface FacetOption {
  value: string
  label: string
  subLabel?: string
  count: number
  selected: boolean
  /** 选中态：去掉后结果变化；未选态：加上后结果变化。delta 为最终结果数相对当前的增减 */
  delta: number
}

export interface Facets {
  eras: FacetOption[]
  sites: FacetOption[]
  total: number
}

export interface PageSlot {
  status: PageStatus
  rows: RubbingRow[]
  error?: string
  /** 最近一次请求 id，用于日志与去重 */
  reqId?: number
}

export interface LogEntry {
  reqId: number
  querySeq: number
  page: number
  startedAt: number
  finishedAt?: number
  delayMs?: number
  status: 'pending' | 'success' | 'error' | 'dropped'
  reason?: string
}

export interface SearchResponse {
  rows: RubbingRow[]
  total: number
  page: number
  pageSize: number
  querySeq: number
  reqId: number
}

/** 模拟网络行为配置，全部只在本地生效 */
export interface MockBehavior {
  baseDelayMs: number
  /** 指定页强制慢（页码从 1 开始），空数组表示不启用 */
  slowPages: number[]
  slowFactor: number
  /** 指定页首次请求失败（再点重试会成功） */
  flakyPages: number[]
  /** 指定页一直失败，直到关闭开关 */
  alwaysFailPages: number[]
  /** 乱序：响应完成顺序随机，验证旧结果不会覆盖新查询 */
  outOfOrder: boolean
}

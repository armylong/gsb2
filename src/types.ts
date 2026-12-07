/** 单个来源标记 */
export interface SourceMarker {
  /** 稳定唯一标识，焦点跟踪和选择状态都靠它 */
  id: string
  /** 展示文案，长度可变 */
  label: string
  /**
   * 收纳优先级：数字越小越优先保留。
   * 与数组顺序（阅读顺序）解耦，排序只用于“谁留下”，
   * 真正渲染时仍按 markers 原数组的相对顺序输出。
   */
  priority: number
  /** 可选角标，用来演示不同内容宽度 */
  badge?: string
}

/** 结果卡片数据 */
export interface SearchResult {
  id: string
  title: string
  /** 命中的来源 id 集合，用于筛选 */
  sourceIds: string[]
  snippet: string
}

/**
 * 图鉴领域模型与纯函数逻辑。
 * 这里不依赖 Vue / 网络，方便用 vitest 直接验证
 * 「按记录定位」「删除后找邻近」「乱序响应归位」等关键行为。
 */

export type SortKey = 'code' | 'name'

export const SORT_LABEL: Record<SortKey, string> = {
  code: '按图鉴编号',
  name: '按名称拼音',
}

export interface Specimen {
  /** 稳定记录 ID，跨排序 / 跨分页不变，是返回定位的唯一依据 */
  id: string
  /** 图鉴编号，例如 TL-0001；code 排序的主键 */
  code: string
  /** 中文展示名 */
  name: string
  /** 名称排序用的拼音键（无声调），保证两种排序结果明显不同且确定 */
  nameKey: string
  category: string
  era: string
  origin: string
  /** 卡片上的短摘要 */
  summary: string
  /** 详情 / 卡片展开后的长说明（含窄屏需要换行的长串） */
  description: string
  tags: string[]
  /** 卡片色卡色相 0-360 */
  hue: number
  rarity: '常见' | '稀有' | '极珍'
}

/** 点击卡片那一刻拍下的「返回锚点」，恢复以这条记录为准，而不是页码或滚动像素 */
export interface AnchorSnapshot {
  id: string
  name: string
  code: string
  nameKey: string
  /** 点击时所处的排序 */
  sort: SortKey
  /** 点击时卡片相对视口顶部的距离，用于回到「同一项附近」的同一视觉位置 */
  viewportTop: number
  /** 点击时卡片所在页（该页当时已加载） */
  page: number
  /** 点击时列表查询上下文的纪元；与当前 epoch 相同说明缓存可直接精确恢复 */
  epoch: number
  clickedAt: number
}

export interface PageResult {
  sort: SortKey
  page: number
  pageSize: number
  total: number
  /** 本地数据集版本号，插入 / 删除 / 重置都会 +1 */
  revision: number
  items: Specimen[]
}

export type ResolveStatus = 'found' | 'deleted'

export interface AnchorResolve {
  status: ResolveStatus
  /** 要滚动到的目标记录：锚点存在时是它自己；被删除时是邻近记录 */
  target: Specimen
  /** 目标在当前排序、当前页大小下所在的 1-based 页 */
  page: number
  /** 目标在该页内的下标（0-based） */
  indexInPage: number
  /** 锚点记录快照（删除场景下用来提示原名） */
  anchor: AnchorSnapshot
  /** 删除场景下，邻近目标相对原位置的方向 */
  neighborDirection?: 'prev' | 'next' | 'same-only'
}

/** 确定性伪随机数生成器，保证每次刷新拿到同一份虚构图鉴 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 两种排序的比较器；同键时用 id 兜底，保证顺序稳定 */
export function compareSpecimen(a: Specimen, b: Specimen, sort: SortKey): number {
  if (sort === 'code') {
    const byCode = a.code.localeCompare(b.code, 'zh-Hans-CN', { numeric: true })
    if (byCode !== 0) return byCode
  } else {
    const byName = a.nameKey.localeCompare(b.nameKey, 'en')
    if (byName !== 0) return byName
  }
  return a.id.localeCompare(b.id)
}

export function sortRecords(records: readonly Specimen[], sort: SortKey): Specimen[] {
  return [...records].sort((a, b) => compareSpecimen(a, b, sort))
}

export function totalPages(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize))
}

/** 服务端分页切片：页号从 1 开始 */
export function slicePage<T>(items: readonly T[], page: number, pageSize: number): T[] {
  const start = (page - 1) * pageSize
  return items.slice(start, start + pageSize)
}

/**
 * 把多页数据按 id 去重合并。
 * 乱序到达 / 重试 / 上下文切换都可能让同一条记录被重复提交，
 * 渲染层永远以 id 为 key，这里再兜一层，确保同项标题不会重复出现。
 */
export function dedupeById(items: readonly Specimen[]): Specimen[] {
  const seen = new Set<string>()
  const out: Specimen[] = []
  for (const item of items) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

/**
 * 在「当前排序后的全量记录」里解析返回锚点。
 * - 锚点记录还在：直接定位它在新排序中的页；
 * - 锚点记录已被删除：用锚点快照里的排序键找到插入位置，
 *   取距离最近的存活记录作为可继续浏览的邻近位置。
 */
export function resolveAnchor(
  allRecords: readonly Specimen[],
  anchor: AnchorSnapshot,
  sort: SortKey,
  pageSize: number,
): AnchorResolve {
  const ordered = sortRecords(allRecords, sort)
  const existingIndex = ordered.findIndex((r) => r.id === anchor.id)

  if (existingIndex !== -1) {
    return {
      status: 'found',
      target: ordered[existingIndex],
      page: Math.floor(existingIndex / pageSize) + 1,
      indexInPage: existingIndex % pageSize,
      anchor,
    }
  }

  // 记录已删除：用锚点快照中「当前排序对应」的键求它原本的插入位置
  const probe: Specimen = {
    id: anchor.id,
    code: anchor.code,
    name: anchor.name,
    nameKey: anchor.nameKey,
    category: '',
    era: '',
    origin: '',
    summary: '',
    description: '',
    tags: [],
    hue: 0,
    rarity: '常见',
  }

  let insertAt = ordered.length
  for (let i = 0; i < ordered.length; i += 1) {
    if (compareSpecimen(probe, ordered[i], sort) < 0) {
      insertAt = i
      break
    }
  }

  // 优先取插入位置上的下一条（原本排在它后面的邻居补位），否则取前一条
  const next = ordered[insertAt]
  const prev = ordered[insertAt - 1]
  const target = next ?? prev
  const direction: AnchorResolve['neighborDirection'] = next
    ? prev
      ? 'next'
      : 'same-only'
    : 'prev'

  if (!target) {
    // 数据集被清空的极端情况：交给调用方展示空态
    return {
      status: 'deleted',
      target: probe,
      page: 1,
      indexInPage: 0,
      anchor,
      neighborDirection: 'same-only',
    }
  }

  const targetIndex = ordered.findIndex((r) => r.id === target.id)
  return {
    status: 'deleted',
    target,
    page: Math.floor(targetIndex / pageSize) + 1,
    indexInPage: targetIndex % pageSize,
    anchor,
    neighborDirection: direction,
  }
}

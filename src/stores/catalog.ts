/**
 * 图鉴列表的全局状态与编排（手写 reactive store，不引入额外依赖）。
 *
 * 关键不变量：
 * 1. 每个页号一个独立 SlotState，失败只影响自己这一页，可单独重试；
 * 2. epoch 在切换排序 / 页大小 / 数据变更时递增，旧纪元的响应一律丢弃，
 *    因此「上一套排序还没回来的数据」不可能混进当前列表；
 * 3. 返回定位以 anchor.id 这条记录为准：缓存有效时按点击时的视口偏移精确还原，
 *    数据或排序变化后用 resolveAnchor 重新解析到记录本身或删除后的邻近记录。
 */
import { reactive } from 'vue'
import { db, mockApi } from '../data/mockApi'
import {
  dedupeById,
  resolveAnchor,
  SORT_LABEL,
  totalPages,
  type AnchorSnapshot,
  type SortKey,
  type Specimen,
} from '../core/catalog'

export const DEFAULT_PAGE_SIZE = 12
const ANCHOR_STORAGE_KEY = 'specimen-catalog:anchor-v1'

export type SlotStatus = 'idle' | 'loading' | 'ok' | 'error'

export interface SlotState {
  page: number
  status: SlotStatus
  items: Specimen[]
  error: string
  total: number
}

export interface LogEntry {
  id: number
  time: string
  sort: SortKey
  page: number
  ms: number
  outcome: 'ok' | 'error' | 'dropped'
  detail: string
}

export type PlanKind = 'exact' | 'relocate-found' | 'relocate-deleted' | 'fresh'

export interface RestorePlan {
  nonce: number
  kind: PlanKind
  /** 滚动目标卡片 id；fresh 时为 null */
  targetId: string | null
  /** 目标卡片期望的视口顶部距离 px */
  desiredTop: number
  banner: string | null
}

export type InvalidateReason = 'sort' | 'pagesize' | 'mutation' | 'reset'

interface StoreState {
  sort: SortKey
  pageSize: number
  /** 查询上下文纪元：任何使已加载页失效的操作都会 +1 */
  epoch: number
  /** 最近一次失效原因，用于生成定位提示 */
  invalidateReason: InvalidateReason | null
  slots: Record<number, SlotState>
  total: number
  expandedIds: Record<string, boolean>
  anchor: AnchorSnapshot | null
  plan: RestorePlan | null
  planNonce: number
  banner: string | null
  /** 滚动锚定开关：关闭后展开 / 补页导致的高度变化会自然推动视口 */
  anchorScrollEnabled: boolean
  consoleOpen: boolean
  guideOpen: boolean
  logs: LogEntry[]
  dataVersion: number
}

function loadPersistedAnchor(): AnchorSnapshot | null {
  try {
    if (typeof sessionStorage === 'undefined') return null
    const raw = sessionStorage.getItem(ANCHOR_STORAGE_KEY)
    return raw ? (JSON.parse(raw) as AnchorSnapshot) : null
  } catch {
    return null
  }
}

function persistAnchor(anchor: AnchorSnapshot | null): void {
  try {
    if (typeof sessionStorage === 'undefined') return
    if (anchor) sessionStorage.setItem(ANCHOR_STORAGE_KEY, JSON.stringify(anchor))
    else sessionStorage.removeItem(ANCHOR_STORAGE_KEY)
  } catch {
    /* 隐私模式等场景下静默忽略 */
  }
}

export function createCatalogStore() {
  const state = reactive<StoreState>({
    sort: 'code',
    pageSize: DEFAULT_PAGE_SIZE,
    epoch: 0,
    invalidateReason: null,
    slots: {},
    total: 0,
    expandedIds: {},
    anchor: loadPersistedAnchor(),
    plan: null,
    planNonce: 0,
    banner: null,
    anchorScrollEnabled: true,
    consoleOpen: false,
    guideOpen: false,
    logs: [],
    dataVersion: db.revision,
  })

  let logSeq = 0
  /** 每页在途请求的 Promise：组件重挂载时重复 enterList 会复用同一个请求 */
  const inflight = new Map<number, Promise<void>>()

  function pushLog(entry: Omit<LogEntry, 'id' | 'time'>): void {
    const now = new Date()
    const time =
      now.toLocaleTimeString('zh-CN', { hour12: false }) +
      '.' +
      String(now.getMilliseconds()).padStart(3, '0')
    state.logs.unshift({ id: (logSeq += 1), time, ...entry })
    if (state.logs.length > 40) state.logs.pop()
  }

  function getSlot(page: number): SlotState {
    let slot = state.slots[page]
    if (!slot) {
      slot = reactive<SlotState>({ page, status: 'idle', items: [], error: '', total: state.total })
      state.slots[page] = slot
    }
    return slot
  }

  /** 使当前所有页缓存失效并开启新纪元（旧请求回来后会被纪元校验丢弃） */
  function invalidateContext(reason: InvalidateReason): void {
    state.epoch += 1
    state.invalidateReason = reason
    state.slots = {}
    state.total = 0
  }

  function publishPlan(plan: Omit<RestorePlan, 'nonce'>): RestorePlan {
    const full: RestorePlan = { ...plan, nonce: (state.planNonce += 1) }
    state.plan = full
    state.banner = plan.banner
    return full
  }

  /** 请求某一页；force 用于失败重试或乱序并发演练 */
  function loadPage(page: number, force = false): Promise<void> {
    const existing = inflight.get(page)
    if (!force && existing && state.slots[page]?.status === 'loading') {
      return existing
    }
    if (!force && state.slots[page]?.status === 'ok') {
      return Promise.resolve()
    }
    const run = loadPageOnce(page, force)
    inflight.set(page, run)
    run.finally(() => inflight.delete(page))
    return run
  }

  async function loadPageOnce(page: number, force: boolean): Promise<void> {
    const ctx = state.epoch
    const reqSort = state.sort
    const slot = getSlot(page)
    if (slot.status === 'loading' && !force) return

    slot.status = 'loading'
    slot.error = ''
    const startedAt = performance.now()

    try {
      const res = await mockApi.fetchPage({ sort: reqSort, page, pageSize: state.pageSize })
      const ms = Math.round(performance.now() - startedAt)

      // 纪元 / 排序 / 页号三重校验：迟到的旧上下文响应只能被丢弃
      if (ctx !== state.epoch || res.sort !== reqSort || res.page !== page) {
        pushLog({
          sort: reqSort,
          page,
          ms,
          outcome: 'dropped',
          detail: `迟到响应已丢弃（请求纪元 ${ctx} / 当前纪元 ${state.epoch}，排序 ${reqSort}）`,
        })
        return
      }

      slot.items = dedupeById(res.items)
      slot.status = 'ok'
      slot.total = res.total
      if (page === 1) state.total = res.total
      pushLog({
        sort: reqSort,
        page,
        ms,
        outcome: 'ok',
        detail: `第 ${page} 页返回 ${res.items.length} 条（共 ${res.total} 条）`,
      })
    } catch (err) {
      const ms = Math.round(performance.now() - startedAt)
      if (ctx !== state.epoch) {
        pushLog({
          sort: reqSort,
          page,
          ms,
          outcome: 'dropped',
          detail: `失败响应属于旧上下文，已丢弃：${err instanceof Error ? err.message : String(err)}`,
        })
        return
      }
      slot.status = 'error'
      slot.error = err instanceof Error ? err.message : String(err)
      pushLog({ sort: reqSort, page, ms, outcome: 'error', detail: slot.error })
    }
  }

  /** 无限滚动：加载当前已请求的最大页之后的下一页。
   *  顺序守卫：最后一个页槽还在加载时不抢先翻页（它 settle 后由视图的 watcher 再链式触发），
   *  最后一页失败时也不自动跳过，把重试权留给该页的错误块。 */
  async function loadNextPage(): Promise<void> {
    const pages = Object.keys(state.slots)
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)
    const maxPage = pages.length ? Math.max(...pages) : 0
    if (maxPage > 0) {
      const last = state.slots[maxPage]
      if (!last || last.status === 'loading' || last.status === 'error') return
    }
    const next = maxPage + 1
    if (state.total && next > totalPages(state.total, state.pageSize)) return
    await loadPage(next)
  }

  /** 并发重取 1..count 页并打开乱序到达开关的典型演练入口 */
  async function drillConcurrent(count = 4): Promise<void> {
    const knownPages = state.total ? totalPages(state.total, state.pageSize) : count
    const n = Math.max(1, Math.min(count, knownPages))
    for (let p = 1; p <= n; p += 1) getSlot(p)
    pushLog({
      sort: state.sort,
      page: 0,
      ms: 0,
      outcome: 'ok',
      detail: `并发发起第 1–${n} 页请求（每页独立槽位，按页号归位）`,
    })
    await Promise.all(Array.from({ length: n }, (_, i) => loadPage(i + 1, true)))
  }

  function setSort(sort: SortKey): void {
    if (state.sort === sort) return
    state.sort = sort
    invalidateContext('sort')
    void enterList()
  }

  function setPageSize(size: number): void {
    if (state.pageSize === size) return
    state.pageSize = size
    invalidateContext('pagesize')
    void enterList()
  }

  function toggleExpand(id: string): void {
    state.expandedIds[id] = !state.expandedIds[id]
  }

  function isExpanded(id: string): boolean {
    return Boolean(state.expandedIds[id])
  }

  /** 卡片被点击时拍下锚点（cardTop 为卡片相对视口顶部的距离） */
  function captureAnchor(record: Specimen, cardTop: number, page: number): void {
    state.anchor = {
      id: record.id,
      name: record.name,
      code: record.code,
      nameKey: record.nameKey,
      sort: state.sort,
      viewportTop: cardTop,
      page,
      epoch: state.epoch,
      clickedAt: Date.now(),
    }
    persistAnchor(state.anchor)
  }

  function clearAnchor(): void {
    state.anchor = null
    persistAnchor(null)
  }

  function dismissBanner(): void {
    state.banner = null
  }

  /** 演练台对网络配置 / 数据的手动操作也写进请求日志，方便同事对照 */
  function note(detail: string): void {
    pushLog({ sort: state.sort, page: 0, ms: 0, outcome: 'ok', detail })
  }

  /**
   * 列表挂载 / 失效后重算恢复计划。
   * 保证调用方拿到 plan 后，目标卡片所在页一定已经有数据（或处于可重试的错误态）。
   */
  async function enterList(): Promise<RestorePlan> {
    const anchor = state.anchor

    if (!anchor) {
      if (state.slots[1]?.status !== 'ok' && state.slots[1]?.status !== 'loading') {
        await loadPage(1)
      }
      return publishPlan({ kind: 'fresh', targetId: null, desiredTop: 0, banner: null })
    }

    // 情况一：锚点捕获于当前纪元，且锚点页仍在 → 直接按视觉偏移精确还原
    if (anchor.epoch === state.epoch && state.slots[anchor.page]?.status === 'ok') {
      return publishPlan({
        kind: 'exact',
        targetId: anchor.id,
        desiredTop: anchor.viewportTop,
        banner: null,
      })
    }

    // 情况二：排序 / 页大小 / 数据发生过变化 → 以记录为准重新解析
    const resolved = resolveAnchor(db.getAll(), anchor, state.sort, state.pageSize)
    const targetPage = resolved.page

    // 连续加载 1..目标页，保证列表是一条完整纵向流（各页槽位独立、乱序也能归位）
    await Promise.all(
      Array.from({ length: targetPage }, (_, i) => loadPage(i + 1)),
    )

    const reason = state.invalidateReason
    const sortLabel = SORT_LABEL[state.sort]

    if (resolved.status === 'found') {
      // reason 为空通常是整页刷新后凭 sessionStorage 锚点重开：数据并未在本会话变化，静默定位即可
      const banner =
        reason === 'sort' || reason === 'pagesize'
          ? `排序 / 分页已调整为「${sortLabel} · 每页 ${state.pageSize} 条」，仍按记录《${anchor.name}》（${anchor.code}）定位到第 ${resolved.page} 页。`
          : reason === 'mutation' || reason === 'reset'
            ? `本地样例数据已${reason === 'reset' ? '重置' : '插入或删除'}，仍按记录《${anchor.name}》（${anchor.code}）找回，定位到第 ${resolved.page} 页。`
            : null
      return publishPlan({
        kind: 'relocate-found',
        targetId: resolved.target.id,
        desiredTop: reason ? 96 : anchor.viewportTop > 0 ? anchor.viewportTop : 96,
        banner,
      })
    }

    // 锚点记录已删除：滚到邻近存活记录，并给出可继续浏览的提示
    const neighborName = resolved.target.name
    const banner =
      resolved.target.id === anchor.id
        ? `原记录《${anchor.name}》已被删除，且当前数据为空，可在演练台重置数据。`
        : `原记录《${anchor.name}》（${anchor.code}）已被删除，已定位到相邻的《${neighborName}》（${resolved.target.code}，第 ${resolved.page} 页），可从这里继续向下浏览。`
    return publishPlan({
      kind: 'relocate-deleted',
      targetId: resolved.target.id === anchor.id ? null : resolved.target.id,
      desiredTop: 96,
      banner,
    })
  }

  /** 演练：插入一条样例数据并使列表上下文失效 */
  function insertSpecimen(): Specimen {
    const created = db.insert()
    state.dataVersion = db.revision
    invalidateContext('mutation')
    pushLog({
      sort: state.sort,
      page: 0,
      ms: 0,
      outcome: 'ok',
      detail: `数据插入：《${created.name}》${created.code}；列表纪元 → ${state.epoch}`,
    })
    void enterList()
    return created
  }

  /** 演练：删除一条记录；setAnchor 用于「删除当前详情项」这种返回后要找邻近的场景 */
  function deleteSpecimen(id: string, options: { setAnchor?: boolean } = {}): Specimen | null {
    const removed = db.remove(id)
    if (!removed) return null
    state.dataVersion = db.revision

    if (options.setAnchor || state.anchor?.id === id) {
      state.anchor = {
        id: removed.id,
        name: removed.name,
        code: removed.code,
        nameKey: removed.nameKey,
        sort: state.sort,
        viewportTop: 96,
        page: 1,
        epoch: state.epoch,
        clickedAt: Date.now(),
      }
      persistAnchor(state.anchor)
    }

    invalidateContext('mutation')
    pushLog({
      sort: state.sort,
      page: 0,
      ms: 0,
      outcome: 'ok',
      detail: `数据删除：《${removed.name}》${removed.code}；列表纪元 → ${state.epoch}`,
    })
    void enterList()
    return removed
  }

  /** 演练：还原种子数据 */
  function resetData(): void {
    db.reset()
    state.dataVersion = db.revision
    invalidateContext('reset')
    pushLog({ sort: state.sort, page: 0, ms: 0, outcome: 'ok', detail: '本地数据已重置为 300 条种子标本' })
    void enterList()
  }

  function toggleConsole(open?: boolean): void {
    state.consoleOpen = open ?? !state.consoleOpen
  }

  function toggleGuide(open?: boolean): void {
    state.guideOpen = open ?? !state.guideOpen
  }

  return {
    state,
    loadPage,
    loadNextPage,
    drillConcurrent,
    setSort,
    setPageSize,
    toggleExpand,
    isExpanded,
    captureAnchor,
    clearAnchor,
    dismissBanner,
    note,
    enterList,
    insertSpecimen,
    deleteSpecimen,
    resetData,
    toggleConsole,
    toggleGuide,
  }
}

export type CatalogStore = ReturnType<typeof createCatalogStore>

/** 应用级单例：路由切换、组件卸载都不丢失已加载页与锚点 */
export const catalogStore = createCatalogStore()

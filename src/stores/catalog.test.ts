import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCatalogStore } from './catalog'
import { db, mockApi, networkConfig } from '../data/mockApi'
import { resolveAnchor, type PageResult } from '../core/catalog'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('catalog store 分页状态机', () => {
  beforeEach(() => {
    networkConfig.baseLatency = 0
    networkConfig.jitter = 0
    networkConfig.delayPage = null
    networkConfig.failOncePage = null
    networkConfig.outOfOrder = false
    networkConfig.spreadMs = 0
    db.reset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('一页成功后写入对应槽位并记录总数', async () => {
    const store = createCatalogStore()
    await store.loadPage(1)
    expect(store.state.slots[1].status).toBe('ok')
    expect(store.state.slots[1].items).toHaveLength(12)
    expect(store.state.total).toBe(300)
  })

  it('指定页首次失败 → 该页 error → 单独强制重试成功，其他页不受影响', async () => {
    networkConfig.failOncePage = 2
    const store = createCatalogStore()
    await store.loadPage(1)
    await store.loadPage(2)

    expect(store.state.slots[1].status).toBe('ok')
    expect(store.state.slots[2].status).toBe('error')
    expect(store.state.slots[2].error).toContain('第 2 页')
    expect(networkConfig.failOncePage).toBeNull()

    await store.loadPage(2, true)
    expect(store.state.slots[2].status).toBe('ok')
    expect(store.state.slots[2].items).toHaveLength(12)
  })

  it('旧排序（旧纪元）迟到的响应被丢弃，不进入当前列表', async () => {
    const oldPage = deferred<PageResult>()
    const newPage = deferred<PageResult>()
    vi.spyOn(mockApi, 'fetchPage')
      .mockImplementationOnce(() => oldPage.promise)
      .mockImplementationOnce(() => newPage.promise)

    const store = createCatalogStore()
    const firstRequest = store.loadPage(1) // 纪元 0 · code
    store.setSort('name') // 纪元 1 · 清空槽位并重新请求第 1 页

    // 旧排序响应很晚才到
    oldPage.resolve({ sort: 'code', page: 1, pageSize: 12, total: 300, revision: 0, items: [] })
    await firstRequest
    await vi.waitFor(() => expect(store.state.logs.some((l) => l.outcome === 'dropped')).toBe(true))

    // 新排序响应到达
    newPage.resolve(db.page('name', 1, 12))
    await vi.waitFor(() => expect(store.state.slots[1]?.status).toBe('ok'))

    const firstName = db.sorted('name')[0].id
    expect(store.state.slots[1].items[0].id).toBe(firstName)
    // 槽位里不允许出现 code 序首页（sp-0001）混在 name 序第一位置
    expect(store.state.slots[1].items[0].id).not.toBe('sp-0001')
  })

  it('多页请求倒着到达时，每页只接到自己页号的数据', async () => {
    const defs = [deferred<PageResult>(), deferred<PageResult>(), deferred<PageResult>()]
    const spy = vi.spyOn(mockApi, 'fetchPage')
    defs.forEach((d) => spy.mockImplementationOnce(() => d.promise))

    const store = createCatalogStore()
    const drill = store.drillConcurrent(3)

    // 故意按 3 → 2 → 1 的顺序放行响应
    defs[2].resolve(db.page('code', 3, 12))
    await Promise.resolve()
    defs[1].resolve(db.page('code', 2, 12))
    await Promise.resolve()
    defs[0].resolve(db.page('code', 1, 12))
    await drill

    expect(store.state.slots[1].items[0].id).toBe('sp-0001')
    expect(store.state.slots[2].items[0].id).toBe('sp-0013')
    expect(store.state.slots[3].items[0].id).toBe('sp-0025')
    const allIds = [1, 2, 3].flatMap((p) => store.state.slots[p].items.map((i) => i.id))
    expect(new Set(allIds).size).toBe(36) // 无重复
  })

  it('锚点纪元一致时 enterList 给出 exact 计划与原视口偏移', async () => {
    const store = createCatalogStore()
    await store.loadPage(1)
    const target = store.state.slots[1].items[3]
    store.captureAnchor(target, 246, 1)

    const plan = await store.enterList()
    expect(plan.kind).toBe('exact')
    expect(plan.targetId).toBe(target.id)
    expect(plan.desiredTop).toBe(246)
    expect(plan.banner).toBeNull()
  })

  it('锚点记录被删除后，enterList 给出 deleted 计划并指向邻近记录', async () => {
    const store = createCatalogStore()
    await store.loadPage(1)
    const target = store.state.slots[1].items[5] // sp-0006

    store.captureAnchor(target, 300, 1)
    const removed = store.deleteSpecimen(target.id, { setAnchor: true })
    expect(removed?.id).toBe(target.id)

    await vi.waitFor(() => expect(store.state.plan?.kind).toBe('relocate-deleted'))
    expect(store.state.plan?.targetId).toBe('sp-0007')
    expect(store.state.banner).toContain('已被删除')

    const loadedIds = Object.values(store.state.slots).flatMap((s) => s.items.map((i) => i.id))
    expect(loadedIds).toContain('sp-0007')
    expect(loadedIds).not.toContain('sp-0006')
  })

  it('停留期间切换排序，存在的锚点记录在新排序中被重新定位到正确页', async () => {
    const store = createCatalogStore()
    const target = db.getById('sp-0065')!
    store.captureAnchor(target, 420, 6)

    store.setSort('name')

    await vi.waitFor(() => expect(store.state.plan?.kind).toBe('relocate-found'))
    expect(store.state.plan?.targetId).toBe('sp-0065')

    const anchor = store.state.anchor!
    const resolved = resolveAnchor(db.getAll(), anchor, 'name', 12)
    expect(store.state.plan?.desiredTop).toBe(96)
    expect(resolved.page).toBeGreaterThanOrEqual(1)
    // 目标页槽最终成功且包含该记录
    await vi.waitFor(() => expect(store.state.slots[resolved.page]?.status).toBe('ok'))
    expect(store.state.slots[resolved.page].items.some((i) => i.id === 'sp-0065')).toBe(true)
  })
})

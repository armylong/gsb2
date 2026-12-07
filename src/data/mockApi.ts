/**
 * 本地模拟后端：
 * - MockCatalogDB 是一份可在运行期插入 / 删除 / 重置的内存数据集；
 * - mockApi.fetchPage 每次只返回一页，并通过 networkConfig 注入延迟、
 *   指定页延迟、指定页「首次失败一次」、倒序到达等网络演练条件。
 * 所有行为都在浏览器本地完成，不需要真实服务。
 */
import { reactive } from 'vue'
import { createInsertedSpecimen, generateSeedSpecimens } from './specimens'
import {
  slicePage,
  sortRecords,
  totalPages,
  type PageResult,
  type SortKey,
  type Specimen,
} from '../core/catalog'

export interface NetworkConfig {
  /** 每个请求的基础延迟 ms */
  baseLatency: number
  /** 额外随机抖动上限 ms */
  jitter: number
  /** 被单独限速的页号（1-based），null 表示不启用 */
  delayPage: number | null
  /** 指定页的额外延迟 ms */
  delayMs: number
  /** 武装中的「首次失败」页号：下一次请求该页失败一次后自动解除 */
  failOncePage: number | null
  /** 乱序到达：让页号越大的请求越早返回 */
  outOfOrder: boolean
  /** 乱序时相邻页之间的延迟差 ms */
  spreadMs: number
}

export const networkConfig = reactive<NetworkConfig>({
  baseLatency: 260,
  jitter: 220,
  delayPage: null,
  delayMs: 1600,
  failOncePage: null,
  outOfOrder: false,
  spreadMs: 140,
})

export class MockApiError extends Error {}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 可变的本地图鉴数据库；revision 随插入 / 删除 / 重置递增 */
class MockCatalogDB {
  private records: Specimen[] = generateSeedSpecimens()
  private insertSerial = 0
  revision = 0

  getAll(): readonly Specimen[] {
    return this.records
  }

  getById(id: string): Specimen | null {
    return this.records.find((r) => r.id === id) ?? null
  }

  sorted(sort: SortKey): Specimen[] {
    return sortRecords(this.records, sort)
  }

  page(sort: SortKey, page: number, pageSize: number): PageResult {
    const ordered = this.sorted(sort)
    return {
      sort,
      page,
      pageSize,
      total: ordered.length,
      revision: this.revision,
      items: slicePage(ordered, page, pageSize),
    }
  }

  insert(): Specimen {
    this.insertSerial += 1
    const created = createInsertedSpecimen(this.insertSerial)
    this.records = [...this.records, created]
    this.revision += 1
    return created
  }

  remove(id: string): Specimen | null {
    const index = this.records.findIndex((r) => r.id === id)
    if (index === -1) return null
    const removed = this.records[index]
    this.records = this.records.filter((_, i) => i !== index)
    this.revision += 1
    return removed
  }

  reset(): void {
    this.records = generateSeedSpecimens()
    this.insertSerial = 0
    this.revision = 0
  }
}

export const db = new MockCatalogDB()

export interface FetchPageParams {
  sort: SortKey
  page: number
  pageSize: number
}

export const mockApi = {
  /** 模拟 GET /api/specimens?sort=&page=&pageSize= */
  async fetchPage(params: FetchPageParams, config: NetworkConfig = networkConfig): Promise<PageResult> {
    const { sort, page, pageSize } = params
    const total = db.getAll().length
    const pages = totalPages(total, pageSize)

    let delay = config.baseLatency + Math.random() * config.jitter
    if (config.outOfOrder) {
      // 并发请求 1..N 时，第 1 页最慢、第 N 页最快，制造「倒着到达」
      delay += Math.max(0, pages - page) * config.spreadMs
    }
    if (config.delayPage === page) {
      delay += config.delayMs
    }
    await sleep(Math.round(delay))

    // 「首次加载失败」：只失败武装后的第一次，重试即成功
    if (config.failOncePage === page) {
      config.failOncePage = null
      throw new MockApiError(`模拟网络故障：第 ${page} 页首次加载失败（演练注入，可单独重试本页）`)
    }

    // 注意：数据在响应真正返回时才读取，因此等待期间的插入 / 删除会反映在结果里
    return db.page(sort, page, pageSize)
  },

  /** 模拟 GET /api/specimens/:id，直链打开详情时使用 */
  async fetchById(id: string): Promise<Specimen | null> {
    await sleep(140 + Math.random() * 160)
    return db.getById(id)
  },
}

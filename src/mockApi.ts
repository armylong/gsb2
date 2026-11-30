import { filterRows, paginate, PAGE_SIZE, pageCount } from './search'
import type { Filters, MockBehavior, SearchResponse } from './types'

/**
 * 本地模拟请求：所有数据都在浏览器里，没有真实网络。
 * 通过 setTimeout 模拟延迟，并按配置制造慢页、失败页和乱序返回。
 */

let reqCounter = 0
/** flaky 页只在「第一次」请求时失败，记录已失败过的页码 */
const flakyFailedOnce = new Set<number>()

export const DEFAULT_BEHAVIOR: MockBehavior = {
  baseDelayMs: 420,
  slowPages: [2],
  slowFactor: 4,
  flakyPages: [3],
  alwaysFailPages: [],
  outOfOrder: true,
}

let behavior: MockBehavior = { ...DEFAULT_BEHAVIOR }

export function getMockBehavior(): MockBehavior {
  return { ...behavior }
}

export function setMockBehavior(next: MockBehavior): void {
  behavior = { ...next }
}

/** 重置 flaky 页的失败记忆（演示控制面板里的「重置失败状态」） */
export function resetFailureMemory(): void {
  flakyFailedOnce.clear()
}

function delayFor(page: number): number {
  const jitter = Math.round(Math.random() * 260)
  let delay = behavior.baseDelayMs + jitter
  if (behavior.slowPages.includes(page)) {
    delay = behavior.baseDelayMs * behavior.slowFactor + jitter
  }
  // 乱序模式：给每次请求叠加随机额外延迟，让后发的请求可能先回来
  if (behavior.outOfOrder) {
    delay += Math.round(Math.random() * 900)
  }
  return delay
}

function shouldFail(page: number): boolean {
  if (behavior.alwaysFailPages.includes(page)) return true
  if (behavior.flakyPages.includes(page) && !flakyFailedOnce.has(page)) {
    flakyFailedOnce.add(page)
    return true
  }
  return false
}

export interface StartedRequest {
  reqId: number
  promise: Promise<SearchResponse>
}

/**
 * 拉取某查询（querySeq）的某一页。
 * querySeq 由调用方维护：条件变化时递增，旧查询的响应由调用方丢弃。
 * reqId 同步返回，便于在请求日志里先登记一笔。
 */
export function fetchPage(filters: Filters, page: number, querySeq: number): StartedRequest {
  const reqId = ++reqCounter
  const delay = delayFor(page)
  const fail = shouldFail(page)

  const promise = new Promise<SearchResponse>((resolve, reject) => {
    window.setTimeout(() => {
      if (fail) {
        reject(
          new Error(
            `模拟请求失败：第 ${page} 页（请求 #${reqId}，延迟 ${delay}ms）。点「重试本页」会重新发起请求。`,
          ),
        )
        return
      }
      const all = filterRows(filters)
      const rows = paginate(all, page)
      resolve({
        rows,
        total: all.length,
        page,
        pageSize: PAGE_SIZE,
        querySeq,
        reqId,
      })
    }, delay)
  })

  return { reqId, promise }
}

export { pageCount }

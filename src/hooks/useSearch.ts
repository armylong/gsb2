import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchPage } from '../mockApi'
import { filterRows, pageCount, defaultFilters } from '../search'
import type { Filters, LogEntry, PageSlot } from '../types'

const MAX_LOGS = 80

function emptySlots(pages: number): PageSlot[] {
  return Array.from({ length: pages }, () => ({ status: 'idle' as const, rows: [] }))
}

export interface SearchState {
  filters: Filters
  /** 当前查询序号，每次条件变化 +1 */
  querySeq: number
  total: number
  pages: number
  slots: PageSlot[]
  logs: LogEntry[]
  /** 最近被丢弃的过期响应数 */
  droppedCount: number
  setFilters: (next: Filters) => void
  retryPage: (page: number) => void
}

export function useSearch(initialFilters: Filters = defaultFilters()): SearchState {
  const [filters, setFiltersState] = useState<Filters>(() => initialFilters)
  const [querySeq, setQuerySeq] = useState(0)
  const [slots, setSlots] = useState<PageSlot[]>(() =>
    emptySlots(pageCount(filterRows(initialFilters).length)),
  )
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [droppedCount, setDroppedCount] = useState(0)

  const seqRef = useRef(0)
  const filtersRef = useRef(filters)
  filtersRef.current = filters

  const appendLog = useCallback((entry: LogEntry) => {
    setLogs((prev) => [entry, ...prev].slice(0, MAX_LOGS))
  }, [])

  const startPage = useCallback(
    (seq: number, page: number) => {
      const { reqId, promise } = fetchPage(filtersRef.current, page, seq)
      appendLog({
        reqId,
        querySeq: seq,
        page,
        startedAt: Date.now(),
        status: 'pending',
      })
      setSlots((prev) => {
        const next = prev.slice()
        next[page - 1] = { status: 'loading', rows: next[page - 1]?.rows ?? [], reqId }
        return next
      })

      promise
        .then((res) => {
          // 序号守卫：慢回来的旧查询结果一律丢弃，不覆盖当前页
          if (res.querySeq !== seqRef.current) {
            setDroppedCount((c) => c + 1)
            appendLog({
              reqId: res.reqId,
              querySeq: res.querySeq,
              page,
              startedAt: 0,
              finishedAt: Date.now(),
              status: 'dropped',
              reason: `属于旧查询 #${res.querySeq}，当前已是 #${seqRef.current}，响应丢弃，列表不变`,
            })
            return
          }
          setSlots((prev) => {
            const next = prev.slice()
            // 二次防护：只接受当前槽位仍是本请求（或其后续重试）时的写入；
            // 已加载的页按页码归位，不会重排或重复拼接
            next[page - 1] = { status: 'done', rows: res.rows, reqId: res.reqId }
            return next
          })
          appendLog({
            reqId: res.reqId,
            querySeq: res.querySeq,
            page,
            startedAt: 0,
            finishedAt: Date.now(),
            status: 'success',
          })
        })
        .catch((err: Error) => {
          // 失败同样校验序号：旧查询的失败也不能污染当前页
          if (seq !== seqRef.current) {
            setDroppedCount((c) => c + 1)
            appendLog({
              reqId,
              querySeq: seq,
              page,
              startedAt: 0,
              finishedAt: Date.now(),
              status: 'dropped',
              reason: `旧查询 #${seq} 的失败响应，已忽略`,
            })
            return
          }
          setSlots((prev) => {
            const next = prev.slice()
            next[page - 1] = { status: 'error', rows: next[page - 1]?.rows ?? [], error: err.message, reqId }
            return next
          })
          appendLog({
            reqId,
            querySeq: seq,
            page,
            startedAt: 0,
            finishedAt: Date.now(),
            status: 'error',
            reason: err.message,
          })
        })
    },
    [appendLog],
  )

  /** 条件变化：序号 +1，槽位全部重置，自动请求第 1 页；其余页等用户点开 */
  const setFilters = useCallback(
    (next: Filters) => {
      const seq = seqRef.current + 1
      seqRef.current = seq
      setQuerySeq(seq)
      setFiltersState(next)
      filtersRef.current = next
      const total = filterRows(next).length
      const pages = pageCount(total)
      setSlots(emptySlots(pages))
      setDroppedCount(0)
      startPage(seq, 1)
    },
    [startPage],
  )

  const retryPage = useCallback(
    (page: number) => {
      // 单页重试只换这一槽位，其他已读页保持原位、不重排不重复
      startPage(seqRef.current, page)
    },
    [startPage],
  )

  // 首次挂载自动发起第 1 页请求（行为配置可能在挂载前被演示面板改过）
  useEffect(() => {
    const seq = seqRef.current + 1
    seqRef.current = seq
    setQuerySeq(seq)
    startPage(seq, 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const total = filterRows(filters).length

  return {
    filters,
    querySeq,
    total,
    pages: pageCount(total),
    slots,
    logs,
    droppedCount,
    setFilters,
    retryPage,
  }
}

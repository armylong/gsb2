import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FilterBar } from './components/FilterBar'
import { ResultList } from './components/ResultList'
import { DetailPanel } from './components/DetailPanel'
import { StashPanel } from './components/StashPanel'
import { MockPanel } from './components/MockPanel'
import { useSearch } from './hooks/useSearch'
import { useStash } from './hooks/useStash'
import { buildAllRows, buildFacets, decodeFilters, defaultFilters, encodeFilters } from './search'
import { getMockBehavior, resetFailureMemory, setMockBehavior } from './mockApi'
import type { Filters, SourceId } from './types'

const ALL_ROWS = buildAllRows()

export default function App() {
  const [initialFilters] = useState<Filters>(() =>
    window.location.hash ? decodeFilters(window.location.hash) : defaultFilters(),
  )
  const search = useSearch(initialFilters)
  const { filters, slots, logs, droppedCount, querySeq } = search
  const stash = useStash()

  const [activeSources, setActiveSources] = useState<Record<string, SourceId>>({})
  const [detailRowId, setDetailRowId] = useState<string | null>(null)
  const [mockNonce, setMockNonce] = useState(0)
  const [shareMessage, setShareMessage] = useState<string>('')
  const listRef = useRef<HTMLDivElement>(null)

  const facets = useMemo(() => buildFacets(filters), [filters])

  // 条件变化同步到 URL hash（replaceState 不制造历史噪音）
  useEffect(() => {
    const encoded = encodeFilters(filters)
    const next = encoded ? `#${encoded}` : window.location.pathname + window.location.search
    window.history.replaceState(null, '', next)
  }, [filters])

  // 别人粘贴分享链接或浏览器前进后退时，按 hash 里的条件重新查询
  useEffect(() => {
    const onHashChange = () => {
      search.setFilters(decodeFilters(window.location.hash))
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const patchFilters = useCallback(
    (patch: Partial<Filters>) => {
      search.setFilters({ ...filters, ...patch })
    },
    [filters, search],
  )

  const toggleIn = (list: string[], value: string) =>
    list.includes(value) ? list.filter((v) => v !== value) : [...list, value]

  const copyShareLink = useCallback(async () => {
    const url = `${window.location.origin}${window.location.pathname}#${encodeFilters(filters)}`
    const text = `查找条件：题字「${filters.text || '（不限）'}」；年代 ${
      filters.eras.join('、') || '（不限）'
    }；出土地 ${filters.sites.join('、') || '（不限）'}\n打开链接即可复现：${url}`
    try {
      await navigator.clipboard.writeText(text)
      setShareMessage('已复制：条件文字 + 可直接打开的链接')
    } catch {
      // 非安全上下文（http）降级：展示文本供手动复制
      setShareMessage(`浏览器不允许自动复制，请手动复制：\n${text}`)
    }
    window.setTimeout(() => setShareMessage(''), 4000)
  }, [filters])

  const openDetail = useCallback((rowId: string) => {
    setDetailRowId(rowId)
  }, [])

  const closeDetail = useCallback(() => {
    const rowId = detailRowId
    setDetailRowId(null)
    // 等模态卸载后滚回上次看的那一行
    if (rowId) {
      window.setTimeout(() => {
        const el = document.querySelector<HTMLElement>(`[data-rowid="${CSS.escape(rowId)}"]`)
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }, 30)
    }
  }, [detailRowId])

  /** 请求逆序演示：先发起一个慢查询，500ms 后再发起新查询，旧响应回来时应被丢弃 */
  const runOutOfOrderDemo = useCallback(() => {
    setMockBehavior({
      ...getMockBehavior(),
      baseDelayMs: 250,
      slowPages: [1],
      slowFactor: 6,
      flakyPages: [],
      alwaysFailPages: [],
      outOfOrder: true,
    })
    resetFailureMemory()
    setMockNonce((n) => n + 1)
    const first: Filters = { text: '题记', eras: [], sites: [] }
    search.setFilters(first)
    window.setTimeout(() => {
      search.setFilters({ ...first, text: '造像' })
    }, 500)
  }, [search])

  // 详情优先取当前结果里带命中解释的行；暂存区里不在结果中的行再回退到静态行
  const rowById = useMemo(() => {
    const map = new Map<string, (typeof ALL_ROWS)[number]>()
    for (const slot of slots) for (const row of slot.rows) map.set(row.rowId, row)
    for (const row of ALL_ROWS) if (!map.has(row.rowId)) map.set(row.rowId, row)
    return map
  }, [slots])
  const detailRow = detailRowId ? rowById.get(detailRowId) ?? null : null

  return (
    <div className="app">
      <header className="app-header">
        <h1>石刻拓片检索范围演示</h1>
        <p className="disclaimer">
          本地演示应用，所有题字、编号、地点、机构均为虚构；请求由浏览器本地模拟，不访问任何服务器。
        </p>
        <div className="share-box">
          <button type="button" className="btn btn-share" onClick={copyShareLink}>
            复制当前查找条件（含可打开的链接）
          </button>
          <button type="button" className="btn btn-share" onClick={runOutOfOrderDemo}>
            一键演示：请求逆序回来
          </button>
          {shareMessage && <p className="share-message">{shareMessage}</p>}
        </div>
      </header>

      {droppedCount > 0 && (
        <div className="race-banner" role="status">
          已有 {droppedCount} 个旧查询的慢响应在回来后被丢弃——当前列表始终只显示最新条件的结果，没有被旧结果覆盖。
          可在右侧请求日志查看每条丢弃记录。
        </div>
      )}

      <div className="layout">
        <main className="main-col">
          <FilterBar
            filters={filters}
            facets={facets}
            total={search.total}
            onTextChange={(text) => patchFilters({ text })}
            onToggleEra={(era) => patchFilters({ eras: toggleIn(filters.eras, era) })}
            onToggleSite={(siteId) => patchFilters({ sites: toggleIn(filters.sites, siteId) })}
            onReset={() => search.setFilters(defaultFilters())}
            onExample={(f) => search.setFilters(f)}
          />
          <ResultList
            slots={slots}
            total={search.total}
            stashedIds={stash.rowIds}
            activeSources={activeSources}
            onSwitchSource={(rowId, source) => setActiveSources((prev) => ({ ...prev, [rowId]: source }))}
            onToggleStash={stash.toggle}
            onOpenDetail={openDetail}
            onLoadPage={search.retryPage}
            onRetryPage={search.retryPage}
            listRef={listRef}
          />
        </main>

        <aside className="side-col">
          <StashPanel
            rowIds={stash.rowIds}
            filters={filters}
            onRemove={stash.remove}
            onClear={stash.clear}
            onOpenDetail={openDetail}
          />
          <MockPanel logs={logs} droppedCount={droppedCount} querySeq={querySeq} nonce={mockNonce} />
        </aside>
      </div>

      {detailRow && <DetailPanel key={detailRow.rowId} row={detailRow} onClose={closeDetail} />}
    </div>
  )
}

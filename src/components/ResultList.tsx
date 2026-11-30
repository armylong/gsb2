import type { PageSlot, RubbingRow, SourceId } from '../types'
import { PAGE_SIZE } from '../search'
import { RubbingCard } from './RubbingCard'

interface ResultListProps {
  slots: PageSlot[]
  total: number
  stashedIds: string[]
  activeSources: Record<string, SourceId>
  onSwitchSource: (rowId: string, source: SourceId) => void
  onToggleStash: (rowId: string) => void
  onOpenDetail: (rowId: string) => void
  onLoadPage: (page: number) => void
  onRetryPage: (page: number) => void
  listRef: React.RefObject<HTMLDivElement>
}

export function ResultList({
  slots,
  total,
  stashedIds,
  activeSources,
  onSwitchSource,
  onToggleStash,
  onOpenDetail,
  onLoadPage,
  onRetryPage,
  listRef,
}: ResultListProps) {
  if (total === 0) {
    return (
      <div className="empty-state" role="status">
        <p>当前条件下没有匹配的拓片登记。</p>
        <p className="empty-hint">可以试试清空年代/出土地，或把题字里的缺字改成 □ 再搜。</p>
      </div>
    )
  }

  return (
    <div className="result-list" ref={listRef}>
      {slots.map((slot, idx) => {
        const page = idx + 1
        return (
          <section className="page-slot" key={page} aria-label={`第 ${page} 页`}>
            <div className="page-head">
              <h4>
                第 {page} 页
                <span className="page-range">
                  （第 {idx * PAGE_SIZE + 1}–{Math.min(idx * PAGE_SIZE + PAGE_SIZE, total)} 行，共 {total} 行）
                </span>
              </h4>
              <PageStatusTag slot={slot} page={page} onLoad={onLoadPage} onRetry={onRetryPage} />
            </div>

            {slot.status === 'idle' && (
              <div className="slot-placeholder">
                <p>这一页还没有发起请求。</p>
                <button type="button" className="btn" onClick={() => onLoadPage(page)}>
                  加载第 {page} 页
                </button>
              </div>
            )}

            {slot.status === 'loading' && (
              <div className="slot-placeholder" role="status">
                <span className="spinner" aria-hidden="true" />
                <p>模拟请求进行中（请求 #{slot.reqId}）……慢页会故意拖到几秒后。</p>
              </div>
            )}

            {slot.status === 'error' && (
              <div className="slot-error" role="alert">
                <p>{slot.error}</p>
                <button type="button" className="btn btn-retry" onClick={() => onRetryPage(page)}>
                  重试本页
                </button>
                <p className="retry-hint">重试只替换这一页：已经读到的其他页不会重排，也不会重复拼接。</p>
              </div>
            )}

            {slot.status === 'done' && (
              <div className="card-stack">
                {slot.rows.map((row: RubbingRow) => (
                  <RubbingCard
                    key={row.rowId}
                    row={row}
                    stashed={stashedIds.includes(row.rowId)}
                    activeSource={activeSources[row.rowId] ?? row.rubbing.versions[0].source}
                    onSwitchSource={onSwitchSource}
                    onToggleStash={onToggleStash}
                    onOpenDetail={onOpenDetail}
                  />
                ))}
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}

function PageStatusTag({
  slot,
  page,
  onLoad,
  onRetry,
}: {
  slot: PageSlot
  page: number
  onLoad: (p: number) => void
  onRetry: (p: number) => void
}) {
  switch (slot.status) {
    case 'idle':
      return (
        <button type="button" className="btn btn-small" onClick={() => onLoad(page)}>
          加载
        </button>
      )
    case 'loading':
      return <span className="status-tag status-loading">请求中</span>
    case 'error':
      return (
        <button type="button" className="btn btn-small btn-retry" onClick={() => onRetry(page)}>
          失败·重试
        </button>
      )
    case 'done':
      return <span className="status-tag status-done">已到达 {slot.rows.length} 行</span>
  }
}

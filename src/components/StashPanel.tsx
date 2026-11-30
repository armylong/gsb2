import { useMemo } from 'react'
import { SOURCES } from '../data'
import { buildAllRows, explainExclusion, filterRows, siteName, siteRegion } from '../search'
import type { Filters } from '../types'

interface StashPanelProps {
  rowIds: string[]
  filters: Filters
  onRemove: (rowId: string) => void
  onClear: () => void
  onOpenDetail: (rowId: string) => void
}

const ALL_ROWS = buildAllRows()

export function StashPanel({ rowIds, filters, onRemove, onClear, onOpenDetail }: StashPanelProps) {
  const currentRowIds = useMemo(() => new Set(filterRows(filters).map((r) => r.rowId)), [filters])
  const rows = rowIds
    .map((id) => ALL_ROWS.find((r) => r.rowId === id))
    .filter((r): r is (typeof ALL_ROWS)[number] => Boolean(r))

  return (
    <section className="stash-panel" aria-label="候选暂存">
      <header className="stash-head">
        <h3>候选暂存（{rowIds.length}）</h3>
        {rowIds.length > 0 && (
          <button type="button" className="link-btn link-btn-danger" onClick={onClear}>
            清空暂存
          </button>
        )}
      </header>
      <p className="stash-hint">切换筛选条件不会清空暂存；不在当前结果里的候选仍可展开，并说明原因。</p>

      {rows.length === 0 && <p className="empty-hint">还没有暂存任何候选。在结果卡片上点「＋ 暂存为候选」。</p>}

      <ul className="stash-list">
        {rows.map((row) => {
          const v = row.pinnedVersion ?? row.rubbing.versions[0]
          const inCurrent = currentRowIds.has(row.rowId)
          const reasons = inCurrent ? [] : explainExclusion(row, filters)
          return (
            <li key={row.rowId} className={inCurrent ? 'stash-item' : 'stash-item stash-item-out'}>
              <button type="button" className="stash-title" onClick={() => onOpenDetail(row.rowId)}>
                {v.title}
                <span className="stash-meta">
                  {row.rubbing.era} · {siteName(row.rubbing.siteId)}（{siteRegion(row.rubbing.siteId)}）·{' '}
                  {SOURCES[v.source].short} {v.catalogNo}
                </span>
              </button>
              <div className="stash-tags">
                {inCurrent ? (
                  <span className="status-tag status-done">在当前结果中</span>
                ) : (
                  <span className="status-tag status-out">不在当前结果</span>
                )}
              </div>
              {!inCurrent && (
                <ul className="exclude-reasons">
                  {reasons.map((reason, i) => (
                    <li key={i}>{reason}</li>
                  ))}
                </ul>
              )}
              <button type="button" className="link-btn link-btn-danger" onClick={() => onRemove(row.rowId)}>
                移出暂存
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

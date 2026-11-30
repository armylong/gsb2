import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useHeadingRef } from '../components/AppLayout'
import { PlaqueCard, PlaqueListItem, PlaqueTableRow } from '../components/PlaqueViews'
import ShareButton from '../components/ShareButton'
import { plaques, zones } from '../data/sampleData'
import { useListScroll } from '../hooks/useListScroll'
import { homePath, zonePath } from '../routes/paths'
import { parseViewParam, useDisplaySettings, type ViewMode } from '../state/displaySettings'

const VIEW_LABELS: Record<ViewMode, string> = {
  card: '卡片',
  list: '详列',
  compact: '紧凑',
}

export default function ZonePage() {
  const headingRef = useHeadingRef()
  const { zoneId = '' } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const urlView = parseViewParam(searchParams.get('view'))
  const { view, setView } = useDisplaySettings(urlView)

  const zone = zones.find((z) => z.id === zoneId)
  const items = plaques.filter((p) => p.zoneId === zoneId)
  const { contentRef } = useListScroll(zoneId, Boolean(zone))

  if (!zone) {
    return (
      <>
        <h1 ref={headingRef} tabIndex={-1} className="page-title route-heading">
          找不到这个展区
        </h1>
        <div className="notice unknown">
          <div className="notice-title">展区 id「{zoneId}」不存在</div>
          它可能已被撤并或链接抄写有误。
          <div className="notice-actions">
            <Link to={homePath()} className="btn primary">
              回首页
            </Link>
          </div>
        </div>
      </>
    )
  }

  const changeView = (next: ViewMode) => {
    setView(next)
    // 展示选项写进 URL, 复制链接时一并带走; 用 replace 避免切换排版污染历史栈
    const params = new URLSearchParams(searchParams)
    params.set('view', next)
    setSearchParams(params, { replace: true })
  }

  return (
    <div ref={contentRef}>
      <nav className="breadcrumb">
        <Link to={homePath()}>首页</Link>
        <span>/</span>
        <span>{zone.name}</span>
      </nav>

      <h1 ref={headingRef} tabIndex={-1} className="page-title route-heading">
        {zone.name}
      </h1>
      <p className="page-desc">
        {zone.intro} 共 {items.length} 件展品。
      </p>

      <div className="toolbar">
        <div className="seg" role="group" aria-label="列表排版">
          {(Object.keys(VIEW_LABELS) as ViewMode[]).map((v) => (
            <button
              key={v}
              type="button"
              className={view === v ? 'active' : ''}
              aria-pressed={view === v}
              onClick={() => changeView(v)}
            >
              {VIEW_LABELS[v]}
            </button>
          ))}
        </div>
        <ShareButton path={zonePath(zone.id, view)} label="复制本展区链接(含排版)" />
      </div>

      {view === 'card' && (
        <div className="plaque-grid">
          {items.map((p) => (
            <PlaqueCard key={p.id} plaque={p} />
          ))}
        </div>
      )}

      {view === 'list' && (
        <div className="plaque-row">
          {items.map((p) => (
            <PlaqueListItem key={p.id} plaque={p} />
          ))}
        </div>
      )}

      {view === 'compact' && (
        <table className="plaque-table">
          <thead>
            <tr>
              <th>匾文</th>
              <th>年代</th>
              <th>书者</th>
              <th>形制</th>
              <th>标记</th>
            </tr>
          </thead>
          <tbody>
            {items.map((p) => (
              <PlaqueTableRow key={p.id} plaque={p} />
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

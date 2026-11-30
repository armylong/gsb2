import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useHeadingRef } from '../components/AppLayout'
import NoteEditor from '../components/NoteEditor'
import PlaqueVisual from '../components/PlaqueVisual'
import ShareButton from '../components/ShareButton'
import { LoadingBox } from '../components/States'
import { fetchPlaque } from '../data/api'
import { plaques, zones } from '../data/sampleData'
import { useAsyncResource } from '../hooks/useAsyncResource'
import { comparePath, homePath, plaquePath, zonePath } from '../routes/paths'
import type { LegacyEntry, Plaque, PlaqueLookup } from '../types'

/** 同展区前后件: 仅在同组内排序, 跨展区不走这里 */
function neighborsOf(plaque: Plaque): { prev?: Plaque; next?: Plaque } {
  const sameZone = plaques.filter((p) => p.zoneId === plaque.zoneId)
  const idx = sameZone.findIndex((p) => p.id === plaque.id)
  return { prev: sameZone[idx - 1], next: sameZone[idx + 1] }
}

export default function PlaquePage() {
  const headingRef = useHeadingRef()
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  // key 只跟 id 走: 同 id 重渲染不重新请求, id 一变旧请求立刻失效(竞态安全)
  const resource = useAsyncResource<PlaqueLookup>(id, () => fetchPlaque(id))

  if (resource.status === 'loading') {
    return (
      <>
        <h1 ref={headingRef} tabIndex={-1} className="page-title route-heading">
          正在打开牌匾…
        </h1>
        <LoadingBox text={id === 'tingyu' ? '「听雨」是慢加载样例, 约 1.8 秒; 此时按后退, 结果回来也不会抢走页面' : undefined} />
      </>
    )
  }

  if (resource.status === 'error' || !resource.data) {
    return (
      <>
        <h1 ref={headingRef} tabIndex={-1} className="page-title route-heading">
          加载失败
        </h1>
        <div className="notice unknown">
          接口暂时不可用, 请稍后重试。
          <div className="notice-actions">
            <button type="button" className="btn primary" onClick={() => navigate(homePath())}>
              回首页
            </button>
          </div>
        </div>
      </>
    )
  }

  const lookup = resource.data

  if (lookup.kind === 'moved') return <MovedView headingRef={headingRef} lookup={lookup} />
  if (lookup.kind === 'withdrawn')
    return <WithdrawnView headingRef={headingRef} legacy={lookup.legacy} />
  if (lookup.kind === 'unknown')
    return <UnknownView headingRef={headingRef} id={lookup.id} />

  return <PlaqueDetail headingRef={headingRef} plaque={lookup.plaque} key={location.pathname} />
}

type HeadingRef = ReturnType<typeof useHeadingRef>

function Breadcrumb({ plaque }: { plaque: Plaque }) {
  const zone = zones.find((z) => z.id === plaque.zoneId)
  return (
    <nav className="breadcrumb">
      <Link to={homePath()}>首页</Link>
      <span>/</span>
      {zone && <Link to={zonePath(zone.id)}>{zone.name}</Link>}
      {zone && <span>/</span>}
      <span>{plaque.title}</span>
    </nav>
  )
}

function PlaqueDetail({ headingRef, plaque }: { headingRef: HeadingRef; plaque: Plaque }) {
  const zone = zones.find((z) => z.id === plaque.zoneId)
  const { prev, next } = neighborsOf(plaque)
  // 同组内另取一件做对照第二件(没有就退回首件)
  const compareOther =
    plaques.find((p) => p.zoneId === plaque.zoneId && p.id !== plaque.id) ?? plaques[0]

  return (
    <>
      <Breadcrumb plaque={plaque} />
      <div className="detail-card">
        <PlaqueVisual plaque={plaque} />
        <div className="detail-head">
          <h1 ref={headingRef} tabIndex={-1} className="page-title route-heading" style={{ margin: 0 }}>
            {plaque.title}
          </h1>
          {plaque.slow && <span className="slow-tag">慢加载样例</span>}
        </div>

        <dl className="detail-meta">
          <div>
            <dt>年代</dt>
            <dd>{plaque.dynasty}</dd>
          </div>
          <div>
            <dt>书者</dt>
            <dd>{plaque.calligrapher}</dd>
          </div>
          <div>
            <dt>所属展区</dt>
            <dd>{zone?.name ?? plaque.zoneId}</dd>
          </div>
          <div>
            <dt>悬挂位置</dt>
            <dd>{plaque.location}</dd>
          </div>
        </dl>

        <p className="detail-desc">{plaque.description}</p>

        <div className="toolbar" style={{ marginTop: 20, marginBottom: 0 }}>
          {/* 同展区前后件: replace 历史项, 后退直接回到来路(列表或上一页), 不会逐件回退 */}
          {prev && (
            <Link className="btn" to={plaquePath(prev.id)} replace>
              ← 上一件 · {prev.title}
            </Link>
          )}
          {next && (
            <Link className="btn" to={plaquePath(next.id)} replace>
              下一件 · {next.title} →
            </Link>
          )}
          {/* 对照是新的查看动作, 用 push: 从对照后退正好回到这件 */}
          <Link className="btn primary" to={comparePath(plaque.id, compareOther.id)}>
            加入对照查看
          </Link>
          <ShareButton path={plaquePath(plaque.id)} />
        </div>
      </div>

      <NoteEditor plaqueId={plaque.id} />
    </>
  )
}

/** 老链接: 已移动 —— 说明原状态, 按钮去新位置, 不做自动跳转, 不产生无限重定向 */
function MovedView({ headingRef, lookup }: { headingRef: HeadingRef; lookup: Extract<PlaqueLookup, { kind: 'moved' }> }) {
  const oldZone = zones.find((z) => z.id === lookup.legacy.oldZoneId)
  const newZone = zones.find((z) => z.id === lookup.plaque.zoneId)
  return (
    <>
      <nav className="breadcrumb">
        <Link to={homePath()}>首页</Link>
        <span>/</span>
        <span>老链接 · {lookup.legacy.oldTitle}</span>
      </nav>
      <h1 ref={headingRef} tabIndex={-1} className="page-title route-heading">
        这件资料已经移走
      </h1>
      <div className="notice moved">
        <div className="notice-title">原状态说明</div>
        <p>
          「{lookup.legacy.oldTitle}」原先位于{oldZone?.name ?? lookup.legacy.oldZoneId}
          , 现已调整到{newZone?.name ?? ''}。
        </p>
        <p>{lookup.legacy.note}</p>
        <p style={{ marginBottom: 0, fontSize: 13 }}>
          为避免无限跳转, 本页不会自动改地址; 你可以手动前往新位置, 新页面的链接才是它现在的永久链接。
        </p>
        <div className="notice-actions">
          <Link className="btn primary" to={plaquePath(lookup.plaque.id)}>
            前往新位置 · {lookup.plaque.title}
          </Link>
          {oldZone && (
            <Link className="btn" to={zonePath(oldZone.id)}>
              返回{oldZone.name}
            </Link>
          )}
        </div>
      </div>
    </>
  )
}

/** 老链接: 已撤下 —— 只留登记信息和返回展区入口 */
function WithdrawnView({ headingRef, legacy }: { headingRef: HeadingRef; legacy: LegacyEntry }) {
  const oldZone = zones.find((z) => z.id === legacy.oldZoneId)
  return (
    <>
      <nav className="breadcrumb">
        <Link to={homePath()}>首页</Link>
        <span>/</span>
        <span>老链接 · {legacy.oldTitle}</span>
      </nav>
      <h1 ref={headingRef} tabIndex={-1} className="page-title route-heading">
        这件资料已撤展
      </h1>
      <div className="notice withdrawn">
        <div className="notice-title">撤下登记</div>
        <p>
          「{legacy.oldTitle}」原属{oldZone?.name ?? legacy.oldZoneId}, 目前不在任何展区展出。
        </p>
        <p>{legacy.note}</p>
        <div className="notice-actions">
          {oldZone && (
            <Link className="btn primary" to={zonePath(oldZone.id)}>
              返回{oldZone.name}
            </Link>
          )}
          <Link className="btn" to={homePath()}>
            回首页
          </Link>
        </div>
      </div>
    </>
  )
}

function UnknownView({ headingRef, id }: { headingRef: HeadingRef; id: string }) {
  return (
    <>
      <nav className="breadcrumb">
        <Link to={homePath()}>首页</Link>
        <span>/</span>
        <span>查无此物</span>
      </nav>
      <h1 ref={headingRef} tabIndex={-1} className="page-title route-heading">
        找不到这件牌匾
      </h1>
      <div className="notice unknown">
        <div className="notice-title">id「{id}」没有对应资料</div>
        它可能从未存在、链接抄写有误, 或资料已被彻底移除且没有保留老链接登记。
        <div className="notice-actions">
          <Link className="btn primary" to={homePath()}>
            回首页
        </Link>
        </div>
      </div>
    </>
  )
}

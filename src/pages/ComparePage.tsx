import { Link, useNavigate, useParams } from 'react-router-dom'
import { useHeadingRef } from '../components/AppLayout'
import PlaqueVisual from '../components/PlaqueVisual'
import ShareButton from '../components/ShareButton'
import { LoadingBox } from '../components/States'
import { fetchCompare } from '../data/api'
import { plaques, zones } from '../data/sampleData'
import { useAsyncResource } from '../hooks/useAsyncResource'
import { comparePath, homePath, plaquePath, zonePath } from '../routes/paths'
import type { CompareResult } from '../data/api'
import type { Plaque, PlaqueLookup } from '../types'

const shapeLabel: Record<Plaque['shape'], string> = {
  horizontal: '横匾',
  vertical: '竖匾',
  fan: '扇形匾',
  gourd: '葫芦匾',
}

/** 渲染一个槽位的四种查询结果, 移动/撤下/查无都在槽位内就地说明 */
function SlotContent({
  lookup,
  slotName,
  onPickReplacement,
}: {
  lookup: PlaqueLookup
  slotName: string
  onPickReplacement: (id: string) => void
}) {
  if (lookup.kind === 'ok' || lookup.kind === 'moved') {
    const p = lookup.plaque
    const zone = zones.find((z) => z.id === p.zoneId)
    return (
      <div>
        {lookup.kind === 'moved' && (
          <div className="notice moved" style={{ padding: '12px 14px' }}>
            此槽位打开的是老链接, 「{lookup.legacy.oldTitle}」已移至{zone?.name}, 现显示其新位置资料。
          </div>
        )}
        <PlaqueVisual plaque={p} />
        <h3>{p.title}</h3>
        <div className="meta" style={{ fontSize: 13, color: 'var(--ink-soft)', lineHeight: 1.9 }}>
          <div>{p.dynasty}</div>
          <div>{p.calligrapher} 书</div>
          <div>
            {shapeLabel[p.shape]} · {zone?.name} · {p.location}
          </div>
          {p.slow && <span className="slow-tag">慢加载样例</span>}
        </div>
        <p className="detail-desc" style={{ fontSize: 14 }}>
          {p.description}
        </p>
        <Link className="btn" to={plaquePath(p.id)}>
          打开单件页
        </Link>
      </div>
    )
  }

  if (lookup.kind === 'withdrawn') {
    const oldZone = zones.find((z) => z.id === lookup.legacy.oldZoneId)
    return (
      <div className="notice withdrawn">
        <div className="notice-title">{slotName} · 已撤展</div>
        「{lookup.legacy.oldTitle}」{lookup.legacy.note}
        <div className="notice-actions">
          {oldZone && (
            <Link className="btn" to={zonePath(oldZone.id)}>
              返回{oldZone.name}
            </Link>
          )}
          <button type="button" className="btn primary" onClick={() => onPickReplacement(plaques[0].id)}>
            换一件继续对照
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="notice unknown">
      <div className="notice-title">{slotName} · 查无此物</div>
      id「{lookup.id}」没有对应资料。
      <div className="notice-actions">
        <button type="button" className="btn primary" onClick={() => onPickReplacement(plaques[0].id)}>
          换一件继续对照
        </button>
      </div>
    </div>
  )
}

export default function ComparePage() {
  const headingRef = useHeadingRef()
  const navigate = useNavigate()
  const { aId = '', bId = '' } = useParams()
  const key = `${aId}|${bId}`
  const resource = useAsyncResource<CompareResult>(key, () => fetchCompare(aId, bId))

  // 下拉换件 = 新的对照组合, push 新历史项; 后退正好回到上一个组合
  const replaceSlot = (slot: 'a' | 'b', nextId: string) => {
    const newA = slot === 'a' ? nextId : aId
    const newB = slot === 'b' ? nextId : bId
    navigate(comparePath(newA, newB))
  }

  return (
    <>
      <nav className="breadcrumb">
        <Link to={homePath()}>首页</Link>
        <span>/</span>
        <span>对照查看</span>
      </nav>
      <h1 ref={headingRef} tabIndex={-1} className="page-title route-heading">
        两件牌匾对照
      </h1>
      <p className="page-desc">
        地址固定到这一对组合, 复制后在新窗口打开仍是同样两件; 换件会留下历史项, 后退可回到之前的组合。
      </p>

      <div className="toolbar">
        <ShareButton path={comparePath(aId, bId)} label="复制这组对照链接" />
        <Link className="btn ghost" to={homePath()}>
          回首页
        </Link>
      </div>

      {resource.status === 'loading' && (
        <LoadingBox text="正在取两件资料; 若其中一件是慢加载样例, 这里会等它, 但你按后退后旧结果不会再回来抢页面" />
      )}

      {resource.status === 'error' && (
        <div className="notice unknown">对照资料加载失败, 请稍后重试。</div>
      )}

      {resource.status === 'ready' && resource.data && (
        <CompareGrid data={resource.data} aId={aId} bId={bId} onReplace={replaceSlot} />
      )}
    </>
  )
}

function CompareGrid({
  data,
  aId,
  bId,
  onReplace,
}: {
  data: CompareResult
  aId: string
  bId: string
  onReplace: (slot: 'a' | 'b', id: string) => void
}) {
  return (
    <div className="compare-grid">
      {(['a', 'b'] as const).map((slot) => {
        const currentId = slot === 'a' ? aId : bId
        const lookup = slot === 'a' ? data.a : data.b
        const resolvedId =
          lookup.kind === 'ok' || lookup.kind === 'moved' ? lookup.plaque.id : currentId
        return (
          <section className="compare-slot" key={slot}>
            <div className="slot-picker">
              <strong style={{ fontSize: 13 }}>{slot === 'a' ? '甲件' : '乙件'}</strong>
              <select
                aria-label={`选择${slot === 'a' ? '甲' : '乙'}件`}
                value={resolvedId}
                onChange={(e) => onReplace(slot, e.target.value)}
              >
                {plaques.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}({zones.find((z) => z.id === p.zoneId)?.name})
                  </option>
                ))}
              </select>
            </div>
            <SlotContent
              lookup={lookup}
              slotName={slot === 'a' ? '甲件' : '乙件'}
              onPickReplacement={(id) => onReplace(slot, id)}
            />
          </section>
        )
      })}
    </div>
  )
}

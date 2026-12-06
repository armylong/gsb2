import { NODES, OPENINGS } from '../model/data'
import { formatFlow } from '../model/solver'
import type { Solution } from '../model/types'

interface Props {
  selected: string
  solution: Solution
  onClose: () => void
}

export function OutsideDetail({ selected, solution, onClose }: Props) {
  const node = NODES[selected]
  if (!node) return null
  const incident = OPENINGS.filter((o) => o.from === selected || o.to === selected)
  const rows = incident
    .map((def) => {
      const edge = solution.edges[def.id]
      const other = def.from === selected ? def.to : def.from
      const signedIntoOutside = def.to === selected ? edge.q : -edge.q
      return { def, edge, other, signedIntoOutside }
    })
    .filter((r) => r.edge.status !== 'closed')

  return (
    <div className="panel room-panel">
      <div className="panel-head">
        <div>
          <h2>{node.name}</h2>
          <span className="panel-sub">
            外侧压力 {solution.pressures[selected].toFixed(0)} Pa · 简化为固定边界
          </span>
        </div>
        <button type="button" className="close-btn" onClick={onClose} aria-label="关闭外侧节点明细">
          ×
        </button>
      </div>

      <div className="outside-detail-note">
        外侧压力是给定边界，不参与内部压力求解。下面列出与本侧直接相连的开口：
      </div>

      {rows.length === 0 ? (
        <div className="empty-hint inline">这一侧没有打开的开口。</div>
      ) : (
        <div className="flow-columns">
          <div className="flow-col">
            <div className="flow-col-title in">
              <span>室外流入室内</span>
            </div>
            {rows.filter((r) => r.signedIntoOutside < -0.5).length === 0 ? (
              <div className="flow-empty">无</div>
            ) : (
              rows
                .filter((r) => r.signedIntoOutside < -0.5)
                .map((r) => (
                  <div className="flow-line" key={`in-${r.def.id}`}>
                    <span className="flow-q">{formatFlow(r.edge.q)}</span>
                    <span className="flow-from">{NODES[r.other].short}</span>
                    <span className="flow-via" title={r.def.name}>
                      {r.def.id}
                    </span>
                  </div>
                ))
            )}
          </div>
          <div className="flow-col">
            <div className="flow-col-title out">
              <span>室内排向室外</span>
            </div>
            {rows.filter((r) => r.signedIntoOutside > 0.5).length === 0 ? (
              <div className="flow-empty">无</div>
            ) : (
              rows
                .filter((r) => r.signedIntoOutside > 0.5)
                .map((r) => (
                  <div className="flow-line" key={`out-${r.def.id}`}>
                    <span className="flow-q">{formatFlow(r.edge.q)}</span>
                    <span className="flow-from">{NODES[r.other].short}</span>
                    <span className="flow-via" title={r.def.name}>
                      {r.def.id}
                    </span>
                  </div>
                ))
            )}
          </div>
        </div>
      )}

      {rows.some((r) => r.edge.status === 'unknown') ? (
        <div className="cancel-note">连接的房间与外侧断开时，这一侧的流向不可确认。</div>
      ) : null}
    </div>
  )
}

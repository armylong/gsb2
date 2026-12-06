import { NODES, OPENINGS } from '../model/data'
import { formatFlow } from '../model/solver'
import { ROOM_STATUS_LABEL } from '../model/compare'
import type { Comparison, Solution } from '../model/types'

interface Props {
  solution: Solution
  comparison: Comparison
  baselineLabel: string
  onFreeze: () => void
  onRestoreBaseline: () => void
  onClearBaseline: () => void
  showGhost: boolean
  onToggleGhost: (value: boolean) => void
}

export function ComparisonPanel({
  solution,
  comparison,
  baselineLabel,
  onFreeze,
  onRestoreBaseline,
  onClearBaseline,
  showGhost,
  onToggleGhost,
}: Props) {
  return (
    <div className="panel compare-panel">
      <div className="panel-head">
        <h2>冻结与对照</h2>
        <span className="panel-sub">
          {comparison.hasBaseline ? `原始布置：${baselineLabel || '已冻结'}` : '尚未冻结原始布置'}
        </span>
      </div>

      <div className="compare-actions">
        <button type="button" className="action primary" onClick={onFreeze}>
          冻结当前为原始布置
        </button>
        <button type="button" className="action" onClick={onRestoreBaseline} disabled={!comparison.hasBaseline}>
          恢复到原始布置
        </button>
        <button type="button" className="action ghost" onClick={onClearBaseline} disabled={!comparison.hasBaseline}>
          解除冻结
        </button>
        <label className="ghost-toggle">
          <input
            type="checkbox"
            checked={showGhost}
            onChange={(e) => onToggleGhost(e.target.checked)}
            disabled={!comparison.hasBaseline}
          />
          在图上叠加原始虚线
        </label>
      </div>

      {!comparison.hasBaseline ? (
        <div className="empty-hint">
          <p>先冻结一份原始布置，再继续操作。冻结后这里会逐项列出：</p>
          <ul>
            <li>直接改了什么（压力、开度、门/窗启闭、风机方向）</li>
            <li>哪几条连线因此变了流量或状态</li>
            <li>变化沿着房间连通一路传到了哪里（图中橙环）</li>
          </ul>
          <p className="muted">冻结只是快照，不会改动当前布置；随时可恢复。</p>
        </div>
      ) : (
        <>
          <div className="change-section">
            <div className="change-title">
              直接改动 <span className="count">{comparison.directChanges.length}</span>
            </div>
            {comparison.directChanges.length === 0 ? (
              <div className="empty-hint inline">布置与原始快照相同，没有改动。</div>
            ) : (
              comparison.directChanges.map((c) => (
                <div className="change-row" key={`${c.kind}-${c.id}`}>
                  <span className={`kind-tag ${c.kind === 'outside' ? 'outside' : 'opening'}`}>
                    {c.kind === 'outside' ? '压力' : '开口'}
                  </span>
                  <span className="change-label">{c.label}</span>
                  <span className="change-values">
                    <span className="was">{c.before}</span>
                    <span className="arrow">→</span>
                    <span className="now">{c.after}</span>
                  </span>
                </div>
              ))
            )}
          </div>

          <div className="change-section">
            <div className="change-title">
              连线结果变化 <span className="count">{comparison.edgeChanges.length}</span>
            </div>
            {comparison.edgeChanges.length === 0 ? (
              <div className="empty-hint inline">没有连线结果变化。</div>
            ) : (
              <table className="compare-table">
                <thead>
                  <tr>
                    <th scope="col">连线</th>
                    <th scope="col">原始流量</th>
                    <th scope="col">现在流量</th>
                    <th scope="col">变化</th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.edgeChanges.map((e) => {
                    const def = OPENINGS.find((o) => o.id === e.edgeId)
                    return (
                      <tr key={e.edgeId} className={e.direct ? 'direct-row' : ''}>
                        <td>
                          {e.direct ? <span className="direct-tag">直改</span> : <span className="prop-tag">波及</span>}
                          {def?.short}
                        </td>
                        <td className="num">{formatFlow(e.baseQ)}</td>
                        <td className="num">{formatFlow(e.nowQ)}</td>
                        <td className="num delta">{deltaArrow(e.baseQ, e.nowQ)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>

          <div className="change-section">
            <div className="change-title">
              传播到的节点{' '}
              <span className="count">
                {comparison.affected.filter((a) => !isOutside(a.nodeId) && a.reach).length}
              </span>
            
            </div>
            {comparison.affected.length === 0 ? (
              <div className="empty-hint inline">没有节点状态或流量变化。</div>
            ) : (
              <div className="affected-list">
                {comparison.affected.map((a) => {
                  const node = NODES[a.nodeId]
                  const outside = isOutside(a.nodeId)
                  return (
                    <div
                      className={`affected-chip${a.reach ? '' : ' no-reach'} depth-${Math.min(3, a.depth)}`}
                      key={`aff-${a.nodeId}`}
                      title={outside ? '直接改动的外侧节点' : undefined}
                    >
                      <span className="affected-dot" />
                      <span className="affected-name">{node?.short ?? a.nodeId}</span>
                      {outside ? (
                        <span className="affected-status">直接受改</span>
                      ) : a.baseStatus === a.nowStatus ? (
                        <span className="affected-status">
                          {ROOM_STATUS_LABEL[a.nowStatus ?? 'quiet']} · 流量 {formatFlow(a.baseIn ?? 0)}→
                          {formatFlow(a.nowIn ?? 0)}
                        </span>
                      ) : (
                        <span className="affected-status">
                          {ROOM_STATUS_LABEL[a.baseStatus ?? 'quiet']} → {ROOM_STATUS_LABEL[a.nowStatus ?? 'quiet']}
                        </span>
                      )}
                      {a.depth > 0 ? (
                        <span className="depth-tag">
                          {a.reach ? `第 ${a.depth} 跳` : '未改变'}
                        </span>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </>
      )}

      <div className="conservation-check">
        <span>简化口径自检</span>
        <span className="check-value">
          全屋送入合计 {formatFlow(sumIn(solution))} · 排出合计 {formatFlow(sumOut(solution))} ·{' '}
          {Math.abs(sumIn(solution) - sumOut(solution)) < 0.05 ? '对得上' : '有差'}
        </span>
      </div>
    </div>
  )
}

function sumIn(solution: Solution): number {
  return Object.values(solution.rooms).reduce((s, r) => s + r.totalIn, 0)
}
function sumOut(solution: Solution): number {
  return Object.values(solution.rooms).reduce((s, r) => s + r.totalOut, 0)
}
function isOutside(id: string): boolean {
  return NODES[id]?.kind === 'outside'
}
function deltaArrow(base: number, now: number): string {
  const d = now - base
  if (Math.abs(d) < 0.25) return '≈ 不变'
  if (Math.abs(base) < 0.25) {
    if (Math.abs(now) < 0.25) return '≈ 不变'
    return now > 0 ? '0 → 有新流' : '0 → 反流'
  }
  if (Math.abs(now) < 0.25) return '→ 无流'
  if (d > 0) return '↑ 增大'
  return '↓ 减小'
}

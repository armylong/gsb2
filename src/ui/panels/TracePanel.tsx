import type { LabStore } from '../../state/useLabStore'
import { formatNum } from '../../math/geometry'

export const TracePanel = ({ store }: { store: LabStore }) => {
  const { doc, evalResult, mode } = store
  const traceId = doc.traceVertexId

  return (
    <div>
      <div className="card">
        <h3>选一个点，前后追它在每一步的位置</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          追踪只认顶点的稳定编号（id），不按坐标就近、也不按字母相邻配对——
          所以即使翻转后两个点的位置互换，追踪线也不会连错。
        </p>
        <div className="row" style={{ flexWrap: 'wrap' }}>
          {doc.vertices.map((v) => (
            <button
              key={v.id}
              className={traceId === v.id ? 'primary' : ''}
              onClick={() => store.setTraceVertex(traceId === v.id ? null : v.id)}
            >
              {v.label}
            </button>
          ))}
        </div>
      </div>

      {traceId && (
        <div className="card">
          <h3>
            {doc.vertices.find((v) => v.id === traceId)?.label} 点的逐步位置
          </h3>
          <table className="coords">
            <thead>
              <tr>
                <th>步骤</th>
                <th>参照系</th>
                <th>纸面坐标</th>
                <th>随图局部坐标</th>
              </tr>
            </thead>
            <tbody>
              {evalResult.steps.map((s, i) => {
                const paper = s.paper[traceId]
                const local = s.local[traceId]
                const op = i === 0 ? null : doc.operations[i - 1]
                return (
                  <tr key={i} style={{ fontWeight: i === store.stepIndex ? 700 : 400, background: i === store.stepIndex ? '#eff6ff' : undefined }}>
                    <td>
                      {i === 0 ? '初始图' : `${i}. ${op?.label ?? ''}`}
                      {op && !op.enabled && <div className="muted">（已关闭）</div>}
                    </td>
                    <td>{op ? (op.frame === 'paper' ? '纸面原轴' : '随图轴') : '—'}</td>
                    <td>{paper ? `(${formatNum(paper.x, mode)}, ${formatNum(paper.y, mode)})` : '—'}</td>
                    <td>{local ? `(${formatNum(local.x, mode)}, ${formatNum(local.y, mode)})` : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="muted" style={{ marginBottom: 0 }}>
            「随图局部坐标」体现要求2：选随图轴的操作只转动随图坐标系，点的局部坐标始终等于初始坐标；
            选纸面原轴时图形与随图系一起被 T 作用，局部坐标按 T⁻¹ 变化。
            每一步都满足「随图系 × 局部坐标 = 纸面坐标」，对照两列可以看清每一步动了谁。
          </p>
        </div>
      )}
    </div>
  )
}

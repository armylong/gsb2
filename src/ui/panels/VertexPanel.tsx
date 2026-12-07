import { useEffect, useState } from 'react'
import type { LabStore } from '../../state/useLabStore'
import { formatNum, type Point } from '../../math/geometry'
import { numFromFraction, numToNumber } from '../../math/exact'
import { parseFractionInput } from '../../math/fraction'

interface Draft {
  x: string
  y: string
  xBad: boolean
  yBad: boolean
}

export const VertexPanel = ({ store }: { store: LabStore }) => {
  const { doc, mode, evalResult, stepIndex } = store
  const step = evalResult.steps[stepIndex]
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})

  // 外部结构变化（载入样例、删除点）后，用真实初始坐标重置草稿
  useEffect(() => {
    setDrafts((prev) => {
      const next: Record<string, Draft> = {}
      for (const v of doc.vertices) {
        next[v.id] = prev[v.id] ?? {
          x: formatNum(v.pos.x, 'exact'),
          y: formatNum(v.pos.y, 'exact'),
          xBad: false,
          yBad: false,
        }
      }
      return next
    })
  }, [doc.vertices])

  const edit = (id: string, field: 'x' | 'y', raw: string): void => {
    const f = parseFractionInput(raw)
    setDrafts((d) => ({
      ...d,
      [id]: { ...d[id], [field]: raw, [field === 'x' ? 'xBad' : 'yBad']: f === null },
    }))
    if (!f) return
    const v = doc.vertices.find((x) => x.id === id)
    if (!v) return
    const next: Point = {
      x: field === 'x' ? numFromFraction(f) : v.pos.x,
      y: field === 'y' ? numFromFraction(f) : v.pos.y,
    }
    store.replaceVertexPos(id, next)
  }

  return (
    <div>
      <div className="card">
        <h3>初始图顶点（方格图上单击空白处也可加点）</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          顶点用稳定编号追踪，重排操作或对照两份过程时都不会认错点。
          坐标支持整数、小数、分数（如 3/4、-1 1/2），输入的分数按精确值保存。
        </p>

        {doc.vertices.map((v) => {
          const cur = step?.paper[v.id]
          const draft = drafts[v.id] ?? {
            x: formatNum(v.pos.x, 'exact'),
            y: formatNum(v.pos.y, 'exact'),
            xBad: false,
            yBad: false,
          }
          const isRoundedReadout = cur && mode === 'integer' && (
            Math.abs(numToNumber(cur.x) - Math.round(numToNumber(cur.x))) > 1e-9 ||
            Math.abs(numToNumber(cur.y) - Math.round(numToNumber(cur.y))) > 1e-9
          )
          return (
            <div className="card" key={v.id} style={{ marginBottom: 8 }}>
              <div className="row">
                <strong style={{ minWidth: 24 }}>{v.label}</strong>
                <label>初始 x</label>
                <input
                  className={draft.xBad ? 'invalid' : ''}
                  value={draft.x}
                  onChange={(e) => edit(v.id, 'x', e.target.value)}
                />
                <label>y</label>
                <input
                  className={draft.yBad ? 'invalid' : ''}
                  value={draft.y}
                  onChange={(e) => edit(v.id, 'y', e.target.value)}
                />
                <button
                  className="small-btn danger"
                  onClick={() => store.removeVertex(v.id)}
                  disabled={doc.vertices.length <= 1}
                  title={doc.vertices.length <= 1 ? '至少保留一个顶点' : '删除顶点'}
                >
                  删
                </button>
              </div>
              <div className="muted">
                第 {stepIndex} 步纸面位置：
                {cur ? `(${formatNum(cur.x, mode)}, ${formatNum(cur.y, mode)})` : '—'}
                {isRoundedReadout && (
                  <span className="mode-note">（整数只是四舍五入读数，内部坐标未被取整）</span>
                )}
              </div>
              <div className="row" style={{ marginTop: 4 }}>
                <button
                  className="small-btn"
                  onClick={() => store.setTraceVertex(doc.traceVertexId === v.id ? null : v.id)}
                >
                  {doc.traceVertexId === v.id ? '取消追踪此点' : '追踪此点'}
                </button>
                {doc.traceVertexId === v.id && <span className="badge" style={{ color: '#b91c1c' }}>追踪中</span>}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

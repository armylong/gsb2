import { useMemo } from 'react'
import type { EvalResult, TransformDoc, ViewState } from '../../state/types'
import type { Point } from '../../math/geometry'
import { exactFromInt, numToNumber } from '../../math/exact'
import { stepColor } from './coords'

interface Props {
  doc: TransformDoc
  evalResult: EvalResult
  stepIndex?: number // 默认最后一步
  width?: number
  height?: number
  showGrid?: boolean
  showLabels?: boolean
  traceVertexId?: string | null
}

/** 自动包围盒，生成恰好装下所有步骤图形的静态视图（练习单/对照用）。 */
const fitView = (doc: TransformDoc, evalResult: EvalResult, width: number, height: number): ViewState => {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const step of evalResult.steps) {
    for (const v of doc.vertices) {
      const p = step.paper[v.id]
      if (!p) continue
      const x = numToNumber(p.x)
      const y = numToNumber(p.y)
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
  }
  if (!Number.isFinite(minX)) return { scale: 30, centerX: 0, centerY: 0 }
  const pad = 1.2
  const spanX = Math.max(2, (maxX - minX) + pad * 2)
  const spanY = Math.max(2, (maxY - minY) + pad * 2)
  const scale = Math.min(width / spanX, height / spanY)
  return {
    scale,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
  }
}

export const MiniFigure = ({
  doc, evalResult, stepIndex, width = 260, height = 220, showGrid = true, showLabels = true, traceVertexId,
}: Props) => {
  const si = stepIndex ?? evalResult.steps.length - 1
  const step = evalResult.steps[si]
  const view = useMemo(() => fitView(doc, evalResult, width, height), [doc, evalResult, width, height])

  const toS = (p: Point): { x: number; y: number } => ({
    x: width / 2 + (numToNumber(p.x) - view.centerX) * view.scale,
    y: height / 2 - (numToNumber(p.y) - view.centerY) * view.scale,
  })

  const pts = doc.vertices.map((v) => step.paper[v.id]).filter(Boolean)
  const poly = pts.map((p) => {
    const s = toS(p)
    return `${s.x},${s.y}`
  }).join(' ')

  const gridLines: React.ReactNode[] = []
  if (showGrid) {
    const xMin = Math.floor(view.centerX - width / view.scale / 2)
    const xMax = Math.ceil(view.centerX + width / view.scale / 2)
    const yMin = Math.floor(view.centerY - height / view.scale / 2)
    const yMax = Math.ceil(view.centerY + height / view.scale / 2)
    for (let x = xMin; x <= xMax; x++) {
      const a = toS({ x: exactFromInt(x), y: exactFromInt(yMin) })
      const b = toS({ x: exactFromInt(x), y: exactFromInt(yMax) })
      gridLines.push(
        <line key={`gx${x}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
          stroke={x === 0 ? '#94a3b8' : '#e2e8f0'} strokeWidth={x === 0 ? 1.4 : 0.8} />,
      )
    }
    for (let y = yMin; y <= yMax; y++) {
      const a = toS({ x: exactFromInt(xMin), y: exactFromInt(y) })
      const b = toS({ x: exactFromInt(xMax), y: exactFromInt(y) })
      gridLines.push(
        <line key={`gy${y}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
          stroke={y === 0 ? '#94a3b8' : '#e2e8f0'} strokeWidth={y === 0 ? 1.4 : 0.8} />,
      )
    }
  }

  const color = stepColor(si)
  const tracePts = traceVertexId
    ? evalResult.steps.slice(0, si + 1).map((s) => s.paper[traceVertexId]).filter(Boolean).map((p) => {
      const q = toS(p)
      return `${q.x},${q.y}`
    }).join(' ')
    : null

  return (
    <svg width={width} height={height} style={{ background: '#fbfdff', borderRadius: 8, display: 'block' }}>
      {gridLines}
      {pts.length >= 3 && (
        <polygon points={poly} fill={color} fillOpacity={0.1} stroke={color} strokeWidth={2}
          strokeDasharray={si === 0 ? '5 3' : undefined} />
      )}
      {pts.length === 2 && (
        <polyline points={poly} fill="none" stroke={color} strokeWidth={2} />
      )}
      {tracePts && <polyline points={tracePts} fill="none" stroke="#dc2626" strokeWidth={1.6} strokeDasharray="4 3" />}
      {doc.vertices.map((v) => {
        const p = step.paper[v.id]
        if (!p) return null
        const s = toS(p)
        const isTrace = v.id === traceVertexId
        return (
          <g key={v.id}>
            <circle cx={s.x} cy={s.y} r={isTrace ? 5 : 4}
              fill={isTrace ? '#dc2626' : '#fff'} stroke={color} strokeWidth={1.8} />
            {showLabels && (
              <text x={s.x + 6} y={s.y - 6} fontSize={12} fontWeight={700} fill="#1f2933">{v.label}</text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

import { useEffect, useMemo, useRef, useState } from 'react'
import type { EvalResult, Operation, TransformDoc, ViewState } from '../../state/types'
import type { Point } from '../../math/geometry'
import { applyAffine, identityAffine, numToNumber, formatPoint } from '../../math/geometry'
import { parseFractionInput, fToNumber } from '../../math/fraction'
import { roundTo, stepColor, toScreen, toWorld, zoomAt } from './coords'
import type { DisplayMode } from '../../state/types'

interface Props {
  doc: TransformDoc
  evalResult: EvalResult
  view: ViewState
  setView: (v: ViewState) => void
  stepIndex: number
  mode: DisplayMode
  onAddVertex: (x: number, y: number) => void
  onMoveVertex: (id: string, x: number, y: number) => void
  flashOpIds: string[] | null
  flashNonce: number
  showFrames: boolean
  showAllSteps: boolean
  showMirrorLines: boolean
  height?: number
  mini?: boolean
}

const ptScreen = (p: Point, view: ViewState, w: number, h: number) => {
  const s = toScreen(numToNumber(p.x), numToNumber(p.y), view, w, h)
  return s
}

const polygonPoints = (pts: Point[], view: ViewState, w: number, h: number): string =>
  pts.map((p) => {
    const s = ptScreen(p, view, w, h)
    return `${s.x},${s.y}`
  }).join(' ')

export const GridCanvas = (props: Props) => {
  const {
    doc, evalResult, view, setView, stepIndex, mode,
    onAddVertex, onMoveVertex, flashOpIds,
    showFrames, showAllSteps, showMirrorLines, mini = false,
  } = props

  const wrapRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 800, h: 600 })
  const dragRef = useRef<{
    kind: 'vertex' | 'pan' | null
    vertexId?: string
    startX: number
    startY: number
    viewAtStart?: ViewState
    moved: boolean
  }>({ kind: null, startX: 0, startY: 0, moved: false })
  const [panning, setPanning] = useState(false)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect
      setSize({ w: Math.max(200, r.width), h: Math.max(200, r.height) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { w, h } = size
  const steps = evalResult.steps

  // ---- 网格 ----
  const grid = useMemo(() => {
    const rawStep = 60 / view.scale // 目标网格间距（纸面单位）
    const mag = 10 ** Math.floor(Math.log10(rawStep))
    const norm = rawStep / mag
    const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag
    const tl = toWorld(0, 0, view, w, h)
    const br = toWorld(w, h, view, w, h)
    const x0 = Math.ceil(Math.min(tl.x, br.x) / step) * step
    const x1 = Math.floor(Math.max(tl.x, br.x) / step) * step
    const y0 = Math.ceil(Math.min(tl.y, br.y) / step) * step
    const y1 = Math.floor(Math.max(tl.y, br.y) / step) * step
    const lines: Array<{ x1: number; y1: number; x2: number; y2: number; axis: boolean }> = []
    for (let x = x0; x <= x1 + step / 2; x += step) {
      const a = toScreen(x, y0, view, w, h)
      const b = toScreen(x, y1, view, w, h)
      lines.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, axis: Math.abs(x) < step / 2 })
    }
    for (let y = y0; y <= y1 + step / 2; y += step) {
      const a = toScreen(x0, y, view, w, h)
      const b = toScreen(x1, y, view, w, h)
      lines.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, axis: Math.abs(y) < step / 2 })
    }
    return { lines, step }
  }, [view, w, h])

  const visibleStepIndices = useMemo(() => {
    if (!showAllSteps) return [stepIndex]
    const list: number[] = []
    for (let i = 0; i <= stepIndex; i++) list.push(i)
    return list
  }, [showAllSteps, stepIndex])

  // ---- 指针交互 ----
  const eventPoint = (e: { clientX: number; clientY: number; currentTarget: EventTarget & Element }): { x: number; y: number } => {
    const rect = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  const onBackgroundPointerDown = (e: React.PointerEvent) => {
    if (e.button === 1 || e.button === 2 || e.shiftKey) {
      ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
      dragRef.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, viewAtStart: view, moved: false }
      setPanning(true)
      return
    }
    dragRef.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, viewAtStart: view, moved: false }
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  }

  const onVertexPointerDown = (e: React.PointerEvent, vertexId: string) => {
    e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    dragRef.current = { kind: 'vertex', vertexId, startX: e.clientX, startY: e.clientY, moved: false }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current
    if (!d.kind) return
    if (Math.abs(e.clientX - d.startX) + Math.abs(e.clientY - d.startY) > 3) d.moved = true
    if (d.kind === 'pan' && d.viewAtStart) {
      setPanning(true)
      setView({
        ...d.viewAtStart,
        centerX: d.viewAtStart.centerX - (e.clientX - d.startX) / d.viewAtStart.scale,
        centerY: d.viewAtStart.centerY + (e.clientY - d.startY) / d.viewAtStart.scale,
      })
    } else if (d.kind === 'vertex' && d.vertexId) {
      const sp = eventPoint(e)
      const world = toWorld(sp.x, sp.y, view, w, h)
      onMoveVertex(d.vertexId, Math.round(world.x), Math.round(world.y))
    }
  }

  const onPointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current
    if (d.kind === 'pan' && !d.moved && !mini) {
      const sp = eventPoint(e)
      const world = toWorld(sp.x, sp.y, view, w, h)
      onAddVertex(Math.round(world.x), Math.round(world.y))
    }
    dragRef.current = { kind: null, startX: 0, startY: 0, moved: false }
    setPanning(false)
  }

  const onWheel = (e: React.WheelEvent) => {
    const sp = eventPoint(e)
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
    setView(zoomAt(view, sp.x, sp.y, factor, w, h))
  }

  // ---- 渲染数据 ----
  const currentStep = steps[stepIndex]
  const traceId = doc.traceVertexId
  const tracePolyline = useMemo(() => {
    if (!traceId) return null
    const pts: string[] = []
    for (let i = 0; i <= stepIndex; i++) {
      const p = steps[i].paper[traceId]
      if (!p) continue
      const s = ptScreen(p, view, w, h)
      pts.push(`${s.x},${s.y}`)
    }
    return pts
  }, [traceId, steps, stepIndex, view, w, h])

  const renderFrameAxes = (frame: EvalResult['steps'][number]['frame'], key: string, color: string) => {
    if (!showFrames || mini) return null
    const origin = { x: identityAffine.t[0], y: identityAffine.t[1] }
    const basisX = { x: identityAffine.m[0][0], y: identityAffine.m[1][0] }
    const basisY = { x: identityAffine.m[0][1], y: identityAffine.m[1][1] }
    const o = applyAffine(frame, origin)
    const ex = applyAffine(frame, basisX)
    const ey = applyAffine(frame, basisY)
    const so = toScreen(numToNumber(o.x), numToNumber(o.y), view, w, h)
    const sx = toScreen(numToNumber(ex.x), numToNumber(ex.y), view, w, h)
    const sy = toScreen(numToNumber(ey.x), numToNumber(ey.y), view, w, h)
    return (
      <g key={key} opacity={0.9}>
        <line x1={so.x} y1={so.y} x2={sx.x} y2={sx.y} stroke={color} strokeWidth={1.6} markerEnd={`url(#arrx-${key})`} />
        <line x1={so.x} y1={so.y} x2={sy.x} y2={sy.y} stroke={color} strokeWidth={1.6} markerEnd={`url(#arry-${key})`} />
        <defs>
          <marker id={`arrx-${key}`} markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
            <path d="M0,0 L6,3 L0,6 Z" fill={color} />
          </marker>
          <marker id={`arry-${key}`} markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
            <path d="M0,0 L6,3 L0,6 Z" fill={color} />
          </marker>
        </defs>
      </g>
    )
  }

  const renderMirrorLine = (op: Operation) => {
    if (!showMirrorLines || op.kind !== 'reflect' || mini) return null
    const axF = parseFractionInput(op.ax)
    const ayF = parseFractionInput(op.ay)
    if (!axF || !ayF) return null
    const ax = fToNumber(axF)
    const ay = fToNumber(ayF)
    let dx = 1
    let dy = 0
    if (op.lineMode === 'twoPoints') {
      const bxF = parseFractionInput(op.bx)
      const byF = parseFractionInput(op.by)
      if (!bxF || !byF) return null
      dx = fToNumber(bxF) - ax
      dy = fToNumber(byF) - ay
    } else {
      const angF = parseFractionInput(op.angle)
      if (!angF) return null
      const r = (fToNumber(angF) * Math.PI) / 180
      dx = Math.cos(r)
      dy = Math.sin(r)
    }
    const len = 40
    const a = toScreen(ax - dx * len, ay - dy * len, view, w, h)
    const b = toScreen(ax + dx * len, ay + dy * len, view, w, h)
    return (
      <line
        key={`mirror-${op.id}`}
        x1={a.x} y1={a.y} x2={b.x} y2={b.y}
        stroke="#94a3b8"
        strokeWidth={1.4}
        strokeDasharray="7 5"
        opacity={0.85}
      />
    )
  }

  return (
    <div ref={wrapRef} className={`stage${panning ? ' panning' : ''}`} style={{ height: mini ? size.h : undefined }}>
      <svg
        width={w}
        height={h}
        onPointerDown={onBackgroundPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onWheel={onWheel}
        onContextMenu={(e) => e.preventDefault()}
      >
        <rect x={0} y={0} width={w} height={h} fill="#fbfdff" />

        {/* 网格 */}
        <g>
          {grid.lines.map((l, i) => (
            <line
              key={i}
              x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2}
              stroke={l.axis ? '#94a3b8' : '#e2e8f0'}
              strokeWidth={l.axis ? 1.8 : 1}
            />
          ))}
          {/* 轴名 */}
          {!mini && (
            <g fill="#64748b" fontSize={12} fontStyle="italic">
              {(() => {
                const ox = toScreen(0, 0, view, w, h)
                const xr = toScreen(1, 0, view, w, h)
                const yr = toScreen(0, 1, view, w, h)
                return (
                  <>
                    <text x={xr.x + 4} y={ox.y - 4}>x</text>
                    <text x={ox.x + 6} y={yr.y - 4}>y</text>
                    <text x={ox.x + 4} y={ox.y + 14}>O</text>
                  </>
                )
              })()}
            </g>
          )}
        </g>

        {/* 翻转参照线（启用中的反射操作） */}
        {doc.operations.slice(0, stepIndex).map(renderMirrorLine)}

        {/* 各步骤多边形 */}
        {visibleStepIndices.map((si) => {
          const step = steps[si]
          const pts = doc.vertices.map((v) => step.paper[v.id]).filter(Boolean)
          if (pts.length < 2) return null
          const color = stepColor(si)
          const isFocus = si === stepIndex
          const isInitial = si === 0
          // 参照系切换后，受影响操作对应的结果步骤在画布上同步高亮
          const affectedByFlash = flashOpIds !== null && si > 0 && flashOpIds.includes(doc.operations[si - 1]?.id)
          return (
            <g key={`poly-${si}`} opacity={isFocus ? 1 : 0.5} className={affectedByFlash ? 'flash-svg' : undefined}>
              {pts.length >= 3 && (
                <polygon
                  points={polygonPoints(pts, view, w, h)}
                  fill={color}
                  fillOpacity={isInitial ? 0.06 : 0.1}
                  stroke={color}
                  strokeWidth={isFocus ? 2.4 : 1.4}
                  strokeDasharray={isInitial ? '6 4' : undefined}
                />
              )}
              {pts.length === 2 && (
                <polyline
                  points={polygonPoints(pts, view, w, h)}
                  fill="none"
                  stroke={color}
                  strokeWidth={isFocus ? 2.4 : 1.4}
                  strokeDasharray={isInitial ? '6 4' : undefined}
                />
              )}
              {renderFrameAxes(step.frame, `frame-${si}`, color)}
            </g>
          )
        })}

        {/* 追踪折线 */}
        {tracePolyline && tracePolyline.length > 1 && (
          <polyline
            points={tracePolyline.join(' ')}
            fill="none"
            stroke="#dc2626"
            strokeWidth={2}
            strokeDasharray="5 4"
            opacity={0.9}
          />
        )}

        {/* 顶点 */}
        {doc.vertices.map((v) => {
          const p = currentStep.paper[v.id]
          if (!p) return null
          const s = ptScreen(p, view, w, h)
          const isTrace = v.id === traceId
          const r = isTrace ? 7 : 5.5
          return (
            <g
              key={v.id}
              onPointerDown={(e) => onVertexPointerDown(e, v.id)}
              style={{ cursor: mini ? 'default' : 'grab' }}
            >
              <circle cx={s.x} cy={s.y} r={r + 3} fill="transparent" />
              <circle
                cx={s.x} cy={s.y} r={r}
                fill={isTrace ? '#dc2626' : '#fff'}
                stroke={isTrace ? '#7f1d1d' : stepColor(stepIndex)}
                strokeWidth={2}
              />
              <text
                x={s.x + 9} y={s.y - 8}
                fontSize={mini ? 11 : 13}
                fontWeight={700}
                fill={isTrace ? '#b91c1c' : '#1f2933'}
              >
                {v.label}
              </text>
              {!mini && (
                <title>{`${v.label}  当前坐标 ${formatPoint(p, mode)}`}</title>
              )}
            </g>
          )
        })}

        {/* 初始位置小提示（聚焦步骤不是初始图时，用空心点标出原始位置） */}
        {!mini && stepIndex > 0 && doc.vertices.map((v) => {
          const p0 = steps[0].paper[v.id]
          const s = ptScreen(p0, view, w, h)
          return <circle key={`ghost-${v.id}`} cx={s.x} cy={s.y} r={3.5} fill="none" stroke="#94a3b8" strokeDasharray="2 2" />
        })}
      </svg>

      {!mini && (
        <div className="corner-readout">
          视图：{view.scale.toFixed(1)} px/单位 · 中心 ({roundTo(view.centerX, 0.01)}, {roundTo(view.centerY, 0.01)})
          <br />
          滚轮缩放 · 拖拽空白处平移 · 单击空白加顶点 · 拖顶点对齐格点
        </div>
      )}
    </div>
  )
}

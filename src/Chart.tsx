import React, { useMemo, useRef } from 'react'
import { Point, Selection, Series } from './types'
import { gapAt, gapHasPointsExport, valueLinear } from './chartHelpers'
import { FlowUnit } from './units'

export interface CutRange {
  seriesId: string
  start: number
  end: number
}

interface Props {
  series: Series[]
  selection: Selection
  onSelection: (s: Selection) => void
  onPointMove: (seriesId: string, index: number, p: Point) => void
  onPointAdd: (seriesId: string, p: Point) => void
  activeSeriesId: string
  timeFactor: number // 1 显示单位 = factor 秒
  flowUnit: FlowUnit
  showLinear: boolean
  showStep: boolean
  cutRanges: CutRange[]
  hoverT: number | null
  onHover: (t: number | null) => void
  svgRef: React.MutableRefObject<SVGSVGElement | null>
}

const W = 920
const H = 420
const ML = 64
const MR = 16
const MT = 16
const MB = 44

type DragMode =
  | { kind: 'sel-start' }
  | { kind: 'sel-end' }
  | { kind: 'sel-move'; offset: number }
  | { kind: 'sel-new' }
  | { kind: 'point'; seriesId: string; index: number }

function niceTicks(min: number, max: number, n: number): number[] {
  if (!(max > min)) return [min]
  const span = max - min
  const raw = span / n
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const steps = [1, 2, 2.5, 5, 10]
  let step = steps[steps.length - 1] * mag
  for (const s of steps) {
    if (s * mag >= raw) {
      step = s * mag
      break
    }
  }
  const out: number[] = []
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) {
    out.push(Math.round(v / step) * step * 1)
  }
  return out
}

export default function Chart(props: Props) {
  const { series, selection, timeFactor, flowUnit } = props
  const dragRef = useRef<DragMode | null>(null)

  const { x0, x1, yMax } = useMemo(() => {
    let lo = Infinity
    let hi = -Infinity
    let vMax = 0
    for (const s of series) {
      for (const p of s.points) {
        lo = Math.min(lo, p.t)
        hi = Math.max(hi, p.t)
        vMax = Math.max(vMax, p.v)
      }
      for (const g of s.gaps) {
        lo = Math.min(lo, g.start)
        hi = Math.max(hi, g.end)
      }
    }
    if (!isFinite(lo)) {
      lo = 0
      hi = 100
      vMax = 10
    }
    lo = Math.min(lo, selection.start)
    hi = Math.max(hi, selection.end)
    const pad = (hi - lo) * 0.06 || 5
    return { x0: lo - pad, x1: hi + pad, yMax: vMax * 1.2 || 1 }
  }, [series, selection])

  const sx = (t: number) => ML + ((t - x0) / (x1 - x0)) * (W - ML - MR)
  const sy = (v: number) => H - MB - (v / yMax) * (H - MT - MB)
  const tx = (px: number) => x0 + ((px - ML) / (W - ML - MR)) * (x1 - x0)
  const ty = (py: number) => ((H - MB - py) / (H - MT - MB)) * yMax

  const toLocal = (e: React.PointerEvent): [number, number] => {
    const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
    return [((e.clientX - rect.left) / rect.width) * W, ((e.clientY - rect.top) / rect.height) * H]
  }

  const clampSel = (s: Selection): Selection => {
    const a = Math.max(x0, Math.min(x1, s.start))
    const b = Math.max(x0, Math.min(x1, s.end))
    return a <= b ? { start: a, end: b } : { start: b, end: a }
  }

  const onPointerDown = (e: React.PointerEvent) => {
    const [px] = toLocal(e)
    const t = tx(px)
    // 1. 选区把手
    if (Math.abs(px - sx(selection.start)) < 9) dragRef.current = { kind: 'sel-start' }
    else if (Math.abs(px - sx(selection.end)) < 9) dragRef.current = { kind: 'sel-end' }
    else {
      // 2. 读数点
      let hit: DragMode | null = null
      for (const s of series) {
        s.points.forEach((p, i) => {
          const dx = px - sx(p.t)
          const dy = toLocal(e)[1] - sy(p.v)
          if (Math.hypot(dx, dy) < 11) hit = { kind: 'point', seriesId: s.id, index: i }
        })
      }
      if (hit) dragRef.current = hit
      else if (px > sx(selection.start) && px < sx(selection.end)) {
        dragRef.current = { kind: 'sel-move', offset: t - selection.start }
      } else {
        dragRef.current = { kind: 'sel-new' }
        props.onSelection({ start: t, end: t })
      }
    }
    ;(e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const [px, py] = toLocal(e)
    const t = tx(px)
    props.onHover(t >= x0 && t <= x1 ? t : null)
    const d = dragRef.current
    if (!d) return
    if (d.kind === 'sel-start') props.onSelection(clampSel({ start: t, end: selection.end }))
    else if (d.kind === 'sel-end') props.onSelection(clampSel({ start: selection.start, end: t }))
    else if (d.kind === 'sel-new') props.onSelection(clampSel({ start: selection.start, end: t }))
    else if (d.kind === 'sel-move') {
      const len = selection.end - selection.start
      props.onSelection(clampSel({ start: t - d.offset, end: t - d.offset + len }))
    } else if (d.kind === 'point') {
      const v = Math.max(0, ty(py))
      props.onPointMove(d.seriesId, d.index, { t: Math.max(0, t), v })
    }
  }

  const onPointerUp = () => {
    dragRef.current = null
  }

  const onDoubleClick = (e: React.MouseEvent) => {
    const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
    const px = ((e.clientX - rect.left) / rect.width) * W
    const py = ((e.clientY - rect.top) / rect.height) * H
    if (px < ML || px > W - MR || py < MT || py > H - MB) return
    props.onPointAdd(props.activeSeriesId, { t: Math.max(0, tx(px)), v: Math.max(0, ty(py)) })
  }

  const xTicks = niceTicks(x0 / timeFactor, x1 / timeFactor, 8)
  const yTicks = niceTicks(0, yMax / flowUnit.factor, 5)

  const linearPath = (s: Series): string => {
    // 按段绘制, 未补录的缺测段断开不画
    const pts = s.points
    if (pts.length < 2) return ''
    let d = ''
    let pen = false
    const sampleFrom = pts[0].t
    const sampleTo = pts[pts.length - 1].t
    const N = 240
    for (let i = 0; i <= N; i++) {
      const t = sampleFrom + ((sampleTo - sampleFrom) * i) / N
      const g = gapAt(s.gaps, t)
      const broken = g && !gapHasPointsExport(s, g)
      const v = broken ? null : valueLinear(pts, t)
      if (v === null) {
        pen = false
        continue
      }
      d += pen ? `L${sx(t).toFixed(1)},${sy(v).toFixed(1)}` : `M${sx(t).toFixed(1)},${sy(v).toFixed(1)}`
      pen = true
    }
    return d
  }

  const stepPath = (s: Series): string => {
    const pts = s.points
    if (pts.length < 1) return ''
    let d = ''
    let pen = false
    for (let i = 0; i < pts.length; i++) {
      const t0 = pts[i].t
      const t1 = i + 1 < pts.length ? pts[i + 1].t : pts[i].t
      const v = pts[i].v
      const g = gapAt(s.gaps, (t0 + t1) / 2)
      const broken = i + 1 < pts.length && g && !gapHasPointsExport(s, g)
      if (broken) {
        pen = false
        continue
      }
      if (!pen) d += `M${sx(t0).toFixed(1)},${sy(v).toFixed(1)}`
      else d += `L${sx(t0).toFixed(1)},${sy(v).toFixed(1)}`
      if (i + 1 < pts.length) d += `L${sx(t1).toFixed(1)},${sy(v).toFixed(1)}`
      pen = true
    }
    return d
  }

  const selX0 = sx(selection.start)
  const selX1 = sx(selection.end)

  return (
    <svg
      ref={props.svgRef}
      viewBox={`0 0 ${W} ${H}`}
      className="chart"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => props.onHover(null)}
      onDoubleClick={onDoubleClick}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <pattern id="gapHatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="8" height="8" fill="rgba(148,163,184,0.12)" />
          <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(100,116,139,0.45)" strokeWidth="2" />
        </pattern>
      </defs>

      {/* 网格与坐标轴 */}
      {xTicks.map((tv) => (
        <g key={`x${tv}`}>
          <line x1={sx(tv * timeFactor)} y1={MT} x2={sx(tv * timeFactor)} y2={H - MB} stroke="#e2e8f0" />
          <text x={sx(tv * timeFactor)} y={H - MB + 18} textAnchor="middle" fontSize="11" fill="#64748b">
            {+tv.toFixed(4)}
          </text>
        </g>
      ))}
      {yTicks.map((vv) => (
        <g key={`y${vv}`}>
          <line x1={ML} y1={sy(vv * flowUnit.factor)} x2={W - MR} y2={sy(vv * flowUnit.factor)} stroke="#e2e8f0" />
          <text x={ML - 6} y={sy(vv * flowUnit.factor) + 4} textAnchor="end" fontSize="11" fill="#64748b">
            {+vv.toFixed(4)}
          </text>
        </g>
      ))}
      <line x1={ML} y1={H - MB} x2={W - MR} y2={H - MB} stroke="#94a3b8" />
      <line x1={ML} y1={MT} x2={ML} y2={H - MB} stroke="#94a3b8" />

      {/* 缺测区间 */}
      {series.flatMap((s, si) =>
        s.gaps.map((g) => (
          <g key={g.id}>
            <rect
              x={sx(g.start)}
              y={series.length > 1 ? (si === 0 ? MT : (MT + H - MB) / 2) : MT}
              width={Math.max(1, sx(g.end) - sx(g.start))}
              height={series.length > 1 ? (H - MB - MT) / 2 : H - MB - MT}
              fill="url(#gapHatch)"
              stroke={s.color}
              strokeOpacity="0.35"
              strokeDasharray="4 3"
            />
            <text
              x={(sx(g.start) + sx(g.end)) / 2}
              y={(series.length > 1 ? (si === 0 ? MT : (MT + H - MB) / 2) : MT) + 14}
              textAnchor="middle"
              fontSize="10"
              fill="#64748b"
            >
              {g.note ?? '缺测'}
            </text>
          </g>
        )),
      )}

      {/* 选区 */}
      <rect x={selX0} y={MT} width={Math.max(0, selX1 - selX0)} height={H - MT - MB} fill="rgba(37,99,235,0.08)" />
      {[selection.start, selection.end].map((t, i) => (
        <g key={i} style={{ cursor: 'ew-resize' }}>
          <line x1={sx(t)} y1={MT} x2={sx(t)} y2={H - MB} stroke="#2563eb" strokeWidth="1.5" />
          <rect x={sx(t) - 4} y={MT} width="8" height={H - MT - MB} fill="transparent" />
          <rect x={sx(t) - 4} y={MT + 4} width="8" height="22" rx="3" fill="#2563eb" />
        </g>
      ))}

      {/* 首尾截下的小段(按折线假设画出被截区域) */}
      {props.cutRanges.map((c, i) => {
        const s = series.find((x) => x.id === c.seriesId)
        if (!s) return null
        const v0 = valueLinear(s.points, c.start)
        const v1 = valueLinear(s.points, c.end)
        if (v0 === null || v1 === null) return null
        return (
          <polygon
            key={`cut${i}`}
            points={`${sx(c.start)},${sy(0)} ${sx(c.start)},${sy(v0)} ${sx(c.end)},${sy(v1)} ${sx(c.end)},${sy(0)}`}
            fill={s.color}
            fillOpacity="0.22"
            stroke={s.color}
            strokeDasharray="3 2"
            strokeOpacity="0.7"
          />
        )
      })}

      {/* 两种假设曲线 */}
      {series.map((s) => (
        <g key={s.id}>
          {props.showStep && <path d={stepPath(s)} fill="none" stroke={s.color} strokeWidth="1.5" strokeDasharray="6 4" opacity="0.85" />}
          {props.showLinear && <path d={linearPath(s)} fill="none" stroke={s.color} strokeWidth="2.2" />}
          {s.points.map((p, i) => (
            <circle
              key={i}
              cx={sx(p.t)}
              cy={sy(p.v)}
              r={s.id === props.activeSeriesId ? 6 : 4.5}
              fill="#fff"
              stroke={s.color}
              strokeWidth="2.5"
              style={{ cursor: 'grab' }}
            />
          ))}
        </g>
      ))}

      {/* 悬停十字线 */}
      {props.hoverT !== null && props.hoverT >= x0 && props.hoverT <= x1 && (
        <g pointerEvents="none">
          <line x1={sx(props.hoverT)} y1={MT} x2={sx(props.hoverT)} y2={H - MB} stroke="#0f172a" strokeWidth="0.8" strokeDasharray="3 3" />
          {series.map((s) => {
            const v = valueLinear(s.points, props.hoverT!)
            if (v === null) return null
            return <circle key={s.id} cx={sx(props.hoverT!)} cy={sy(v)} r="4" fill={s.color} />
          })}
        </g>
      )}
    </svg>
  )
}

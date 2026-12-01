import { useEffect, useMemo, useRef, useState } from 'react'
import type { AnalysisResult, TimetableData, Train } from '../model/types'
import { fmtTime } from '../model/time'
import { trainPath } from '../model/edit'

const PAD_LEFT = 120
const PAD_RIGHT = 70
const PAD_TOP = 28
const PAD_BOTTOM = 30
const ROW_H = 92
const PX_PER_MIN = 5
const DOT_R = 5.5

export interface GraphSelection {
  trainId: string | null
  stopIndex: number | null
}

interface Props {
  data: TimetableData
  analysis: AnalysisResult
  selection: GraphSelection
  activeConflictId: string | null
  onSelectTrain: (trainId: string, stopIndex: number | null) => void
  onEditDwell: (trainId: string, stopIndex: number, dwell: number, scope: 'station' | 'cascade') => void
  onBeginDrag: () => void
  onEndDrag: () => void
}

interface HoverState {
  x: number
  y: number
  title: string
  lines: string[]
}

function seriesColor(slot: number): string {
  return `var(--series-${((slot - 1) % 8) + 1})`
}

export default function TimetableGraph({
  data,
  analysis,
  selection,
  activeConflictId,
  onSelectTrain,
  onEditDwell,
  onBeginDrag,
  onEndDrag,
}: Props) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [hover, setHover] = useState<HoverState | null>(null)
  const [dragging, setDragging] = useState<{ trainId: string; stopIndex: number } | null>(null)
  const [dragScope, setDragScope] = useState<'station' | 'cascade'>('cascade')

  const timeBounds = useMemo(() => {
    let min = Infinity
    let max = -Infinity
    for (const t of data.trains) {
      for (const s of t.stops) {
        min = Math.min(min, s.arrive)
        max = Math.max(max, s.depart)
      }
    }
    return { min: Math.floor((min - 10) / 10) * 10, max: Math.ceil((max + 10) / 10) * 10 }
  }, [data])

  const width = PAD_LEFT + (timeBounds.max - timeBounds.min) * PX_PER_MIN + PAD_RIGHT
  const height = PAD_TOP + (data.stations.length - 1) * ROW_H + PAD_BOTTOM

  const x = (min: number) => PAD_LEFT + (min - timeBounds.min) * PX_PER_MIN
  const y = (stationPos: number) => PAD_TOP + stationPos * ROW_H

  const hourTicks = useMemo(() => {
    const ticks: number[] = []
    const start = Math.ceil(timeBounds.min / 60) * 60
    for (let t = start; t <= timeBounds.max; t += 60) ticks.push(t)
    return ticks
  }, [timeBounds])

  const conflictMap = useMemo(() => {
    const byTrain = new Map<string, Set<string>>()
    for (const c of analysis.conflicts) {
      for (const id of [c.trainA, c.trainB]) {
        const set = byTrain.get(id) ?? new Set<string>()
        set.add(c.id)
        byTrain.set(id, set)
      }
    }
    return byTrain
  }, [analysis])

  const turnTrainSet = useMemo(() => {
    const set = new Set<string>()
    for (const w of analysis.turnWarnings) {
      set.add(w.firstTrain)
      set.add(w.secondTrain)
    }
    return set
  }, [analysis.turnWarnings])

  const activeConflict = analysis.conflicts.find((c) => c.id === activeConflictId) ?? null
  const highlightTrains = useMemo(() => {
    const set = new Set<string>()
    if (activeConflict) {
      set.add(activeConflict.trainA)
      set.add(activeConflict.trainB)
    }
    return set
  }, [activeConflict])

  const dimOthers = highlightTrains.size > 0

  function svgPoint(clientX: number, clientY: number) {
    const svg = svgRef.current
    if (!svg) return { x: 0, y: 0 }
    const rect = svg.getBoundingClientRect()
    return { x: clientX - rect.left, y: clientY - rect.top }
  }

  function timeFromClientX(clientX: number): number {
    const p = svgPoint(clientX, 0).x
    return timeBounds.min + (p - PAD_LEFT) / PX_PER_MIN
  }

  function startDrag(train: Train, stopIndex: number, e: React.PointerEvent) {
    e.stopPropagation()
    onSelectTrain(train.id, stopIndex)
    setDragging({ trainId: train.id, stopIndex })
    onBeginDrag()
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!dragging) return
    const train = data.trains.find((t) => t.id === dragging.trainId)
    if (!train) return
    const stop = train.stops[dragging.stopIndex]
    const t = timeFromClientX(e.clientX)
    // 拖的是「出发时刻」：到点不动，重算停留；级联时后续整体平移
    const newDwell = Math.max(0, Math.round(t - stop.arrive))
    setHover({
      x: e.clientX,
      y: e.clientY,
      title: `${train.code} · ${data.stations.find((s) => s.id === stop.stationId)?.name}`,
      lines: [
        `到 ${fmtTime(stop.arrive)}　改后开 ${fmtTime(stop.arrive + newDwell)}`,
        `停留 ${newDwell} 分（${dragScope === 'cascade' ? '后续时刻一起挪' : '只改本站'}）`,
        '按住 Shift：只改本站',
      ],
    })
    onEditDwell(train.id, dragging.stopIndex, newDwell, dragScope)
  }

  function endDrag() {
    if (dragging) onEndDrag()
    setDragging(null)
    setHover(null)
  }

  // 兜底：指针在 SVG 外抬起时也能结束事务，避免撤销历史停记
  useEffect(() => {
    if (!dragging) return
    const up = () => endDrag()
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => {
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging])

  function onKeyScope(e: React.PointerEvent) {
    setDragScope(e.shiftKey ? 'station' : 'cascade')
  }

  function linePath(train: Train): string {
    const pts = trainPath(data, train)
    const d: string[] = []
    pts.forEach((p, i) => {
      d.push(`${i === 0 ? 'M' : 'L'} ${x(p.arrive)} ${y(p.stationPos)}`)
      if (p.depart !== p.arrive) d.push(`L ${x(p.depart)} ${y(p.stationPos)}`)
    })
    return d.join(' ')
  }

  return (
    <div className="graph-scroll">
      <svg
        ref={svgRef}
        className="timetable"
        width={width}
        height={height}
        onPointerMove={(e) => {
          onKeyScope(e)
          onPointerMove(e)
        }}
        onPointerUp={endDrag}
        onPointerLeave={() => {
          if (!dragging) setHover(null)
        }}
        role="img"
        aria-label="列车运行图：横向为时刻，纵向为车站"
      >
        {/* 时间刻度（整点） */}
        {hourTicks.map((t) => (
          <g key={t}>
            <line className="grid-line" x1={x(t)} x2={x(t)} y1={PAD_TOP - 8} y2={height - PAD_BOTTOM + 8} />
            <text className="axis-text" x={x(t)} y={16} textAnchor="middle">
              {fmtTime(t)}
            </text>
          </g>
        ))}

        {/* 车站横线与站名 */}
        {data.stations.map((station, i) => (
          <g key={station.id}>
            <line
              className="station-line"
              x1={PAD_LEFT - 10}
              x2={width - PAD_RIGHT + 10}
              y1={y(i)}
              y2={y(i)}
            />
            <text className="station-text" x={PAD_LEFT - 16} y={y(i) + 4} textAnchor="end">
              {station.name}
            </text>
            <text x={PAD_LEFT - 16} y={y(i) + 18} textAnchor="end">
              {station.hasSiding ? '主线+副线' : `位置×${station.capacity}`}
            </text>
          </g>
        ))}

        {/* 冲突高亮带：按所在位置（区间或车站）画矩形 */}
        {analysis.conflicts.map((c) => {
          const isSection = c.locationId.includes('|')
          let top: number
          let h: number
          if (isSection) {
            const [a, b] = c.locationId.split('|')
            const ia = data.stations.findIndex((s) => s.id === a)
            const ib = data.stations.findIndex((s) => s.id === b)
            top = y(Math.min(ia, ib))
            h = Math.abs(y(ib) - y(ia))
          } else {
            const ia = data.stations.findIndex((s) => s.id === c.locationId)
            top = y(ia) - 10
            h = 20
          }
          const active = c.id === activeConflictId
          return (
            <rect
              key={c.id}
              className={`conflict-band ${active ? 'active' : ''} fill-${c.kind}`}
              x={x(c.startMin)}
              y={top}
              width={Math.max(4, x(c.endMin) - x(c.startMin))}
              height={h}
              rx={4}
              fill={`var(--status-${c.kind === 'headon' ? 'critical' : c.kind === 'headway' ? 'warning' : 'serious'})`}
            />
          )
        })}

        {/* 列车折线 */}
        {data.trains.map((train) => {
          const color = seriesColor(train.colorSlot)
          const involved = conflictMap.get(train.id)?.size ?? 0
          const isSelected = selection.trainId === train.id
          const isHighlight = highlightTrains.has(train.id)
          const cls = [
            'train-line',
            isSelected ? 'selected' : '',
            dimOthers && !isHighlight ? 'dimmed' : '',
          ].join(' ')
          return (
            <g key={train.id}>
              <path
                className={cls}
                d={linePath(train)}
                stroke={color}
                strokeDasharray={turnTrainSet.has(train.id) ? '7 3' : undefined}
                onClick={(e) => {
                  e.stopPropagation()
                  onSelectTrain(train.id, null)
                }}
              />
              {/* 到开点圆点：arrive 点描边、depart 实心；副线站画小菱形 */}
              {train.stops.map((stop, si) => {
                const pos = data.stations.findIndex((s) => s.id === stop.stationId)
                const dotCls = [
                  'stop-dot',
                  dimOthers && !isHighlight ? 'dimmed' : '',
                  dragging?.trainId === train.id && dragging.stopIndex === si ? 'dragging' : '',
                ].join(' ')
                return (
                  <g key={`${stop.stationId}-${si}`}>
                    {stop.depart > stop.arrive && (
                      <circle
                        className={dotCls}
                        cx={x(stop.arrive)}
                        cy={y(pos)}
                        r={DOT_R - 1.5}
                        fill="var(--surface)"
                        stroke={color}
                        onPointerDown={(e) => startDrag(train, si, e)}
                        onPointerEnter={(e) =>
                          setHover({
                            x: e.clientX,
                            y: e.clientY,
                            title: `${train.code} 到达 ${data.stations[pos].name}`,
                            lines: [`${fmtTime(stop.arrive)} 到 / ${fmtTime(stop.depart)} 开，停 ${stop.depart - stop.arrive} 分`],
                          })
                        }
                        onPointerLeave={() => setHover(null)}
                      />
                    )}
                    <circle
                      className={dotCls}
                      cx={x(stop.depart)}
                      cy={y(pos)}
                      r={DOT_R}
                      fill={color}
                      onPointerDown={(e) => startDrag(train, si, e)}
                      onPointerEnter={(e) =>
                        setHover({
                          x: e.clientX,
                          y: e.clientY,
                          title: `${train.code} · ${data.stations[pos].name}`,
                          lines: [
                            `${fmtTime(stop.arrive)} 到 / ${fmtTime(stop.depart)} 开`,
                            stop.depart > stop.arrive
                              ? `停留 ${stop.depart - stop.arrive} 分，${stop.track === 'siding' ? '停副线' : stop.track === 'main' ? '走主线' : '线路自动'}`
                              : '通过不停车',
                            '拖动改出发时刻（Shift=只改本站）',
                          ],
                        })
                      }
                      onPointerLeave={() => setHover(null)}
                    />
                    {stop.track === 'siding' && (
                      <text
                        className="siding-badge"
                        x={x(stop.depart) + 9}
                        y={y(pos) - 8}
                        fill={color}
                      >
                        副
                      </text>
                    )}
                  </g>
                )
              })}
              {/* 车次标签放在折线末端 */}
              {(() => {
                const last = train.stops[train.stops.length - 1]
                const pos = data.stations.findIndex((s) => s.id === last.stationId)
                return (
                  <text
                    className={`train-label ${dimOthers && !isHighlight ? 'dimmed' : ''}`}
                    x={x(last.arrive) + 10}
                    y={y(pos) + 4}
                    fill={color}
                  >
                    {train.code}
                    {involved > 0 ? ` ⚠${involved}` : ''}
                  </text>
                )
              })()}
            </g>
          )
        })}
      </svg>

      {hover && (
        <div className="tooltip-box" style={{ left: Math.min(hover.x + 14, window.innerWidth - 280), top: hover.y + 14 }}>
          <div className="tt-title">{hover.title}</div>
          {hover.lines.map((l, i) => (
            <div className="tt-row" key={i}>
              {l}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

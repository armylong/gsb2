import React, { useEffect, useRef, useState } from 'react'
import {
  Crossing,
  GridData,
  LevelContours,
  Path,
  Pt,
  Transect,
  distToSegment,
} from './contour'

export type Mode = 'edit' | 'transect' | 'pan'

export interface Transform {
  k: number
  tx: number
  ty: number
}

export const VIEW_W = 920
export const VIEW_H = 620

export function fitTransform(grid: GridData): Transform {
  const k = Math.min((VIEW_W - 60) / grid.cols, (VIEW_H - 60) / grid.rows)
  return {
    k,
    tx: (VIEW_W - grid.cols * k) / 2,
    ty: (VIEW_H - grid.rows * k) / 2,
  }
}

export interface HoverInfo {
  clientX: number
  clientY: number
  level: number
  path: Path
}

interface Props {
  grid: GridData
  contours: Map<number, LevelContours>
  levels: number[]
  selectedLevel: number | null
  mode: Mode
  transform: Transform
  setTransform: React.Dispatch<React.SetStateAction<Transform>>
  selectedNode: { r: number; c: number } | null
  onSelectNode: (n: { r: number; c: number } | null) => void
  transect: Transect | null
  onTransect: (t: Transect) => void
  crossings: Crossing[]
  hoverCrossing: number | null
  setHoverCrossing: (id: number | null) => void
  snapshot: { level: number; paths: Path[] } | null
  onInspectSaddle: (i: number, j: number) => void
  hoverT: number | null
  cellMeters: number
}

const pathD = (p: Path) =>
  p.pts.map((q, k) => `${k === 0 ? 'M' : 'L'} ${q.x} ${q.y}`).join(' ') +
  (p.closed ? ' Z' : '')

export default function MapView(props: Props) {
  const {
    grid,
    transform,
    setTransform,
    mode,
  } = props
  const svgRef = useRef<SVGSVGElement>(null)
  const [hover, setHover] = useState<HoverInfo | null>(null)
  const drag = useRef<
    | { kind: 'pan'; sx: number; sy: number; t0: Transform }
    | { kind: 'transect'; p0: Pt }
    | null
  >(null)

  const toGrid = (e: { clientX: number; clientY: number }): Pt => {
    const rect = svgRef.current!.getBoundingClientRect()
    const sx = ((e.clientX - rect.left) / rect.width) * VIEW_W
    const sy = ((e.clientY - rect.top) / rect.height) * VIEW_H
    return { x: (sx - transform.tx) / transform.k, y: (sy - transform.ty) / transform.k }
  }

  // 滚轮缩放(需要非 passive 监听才能 preventDefault)
  useEffect(() => {
    const el = svgRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const sx = ((e.clientX - rect.left) / rect.width) * VIEW_W
      const sy = ((e.clientY - rect.top) / rect.height) * VIEW_H
      setTransform((t: Transform) => {
        const k2 = Math.min(400, Math.max(8, t.k * Math.exp(-e.deltaY * 0.0012)))
        return {
          k: k2,
          tx: sx - ((sx - t.tx) / t.k) * k2,
          ty: sy - ((sy - t.ty) / t.k) * k2,
        }
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [setTransform])

  const onMouseDown = (e: React.MouseEvent) => {
    if (mode === 'pan') {
      drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, t0: transform }
    } else if (mode === 'transect') {
      const p = toGrid(e)
      drag.current = { kind: 'transect', p0: p }
      props.onTransect({ p0: p, p1: p })
    }
  }

  const onMouseMove = (e: React.MouseEvent) => {
    const d = drag.current
    if (d?.kind === 'pan') {
      const rect = svgRef.current!.getBoundingClientRect()
      const dx = ((e.clientX - d.sx) / rect.width) * VIEW_W
      const dy = ((e.clientY - d.sy) / rect.height) * VIEW_H
      setTransform({ k: d.t0.k, tx: d.t0.tx + dx, ty: d.t0.ty + dy })
      return
    }
    if (d?.kind === 'transect') {
      props.onTransect({ p0: d.p0, p1: toGrid(e) })
      return
    }
    // 悬停:找最近的等高线段,报告标高与经过的格子
    const p = toGrid(e)
    let best: { level: number; path: Path; dist: number } | null = null
    const tol = 14 / transform.k
    for (const [lv, lc] of props.contours) {
      for (const path of lc.paths) {
        for (const si of path.segIdx) {
          const s = lc.segments[si]
          const dist = distToSegment(p, s.a, s.b)
          if (dist < tol && (!best || dist < best.dist))
            best = { level: lv, path, dist }
        }
      }
    }
    if (best)
      setHover({
        clientX: e.clientX,
        clientY: e.clientY,
        level: best.level,
        path: best.path,
      })
    else setHover(null)
  }

  const onMouseUp = (e: React.MouseEvent) => {
    const d = drag.current
    drag.current = null
    if (d?.kind === 'transect') {
      const p1 = toGrid(e)
      const len = Math.hypot(p1.x - d.p0.x, p1.y - d.p0.y)
      if (len < 0.05 && props.transect) {
        // 误触:保留原测线
        props.onTransect(props.transect)
      } else if (len >= 0.05) {
        props.onTransect({ p0: d.p0, p1 })
      }
      return
    }
    if (mode === 'edit') {
      // 点击选中最近格点
      const p = toGrid(e)
      let best: { r: number; c: number; dist: number } | null = null
      for (let r = 0; r <= grid.rows; r++)
        for (let c = 0; c <= grid.cols; c++) {
          const dist = Math.hypot(p.x - c, p.y - r)
          if (!best || dist < best.dist) best = { r, c, dist }
        }
      if (best && best.dist < 0.45) props.onSelectNode({ r: best.r, c: best.c })
      else props.onSelectNode(null)
    }
  }

  const sel = props.selectedLevel
  const selContours = sel != null ? props.contours.get(sel) : undefined

  const hoverPtOnTransect =
    props.hoverT != null && props.transect
      ? {
          x:
            props.transect.p0.x +
            props.hoverT * (props.transect.p1.x - props.transect.p0.x),
          y:
            props.transect.p0.y +
            props.hoverT * (props.transect.p1.y - props.transect.p0.y),
        }
      : null

  return (
    <div style={{ position: 'relative' }}>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        style={{
          width: '100%',
          background: '#fbfbf8',
          border: '1px solid #ccc',
          cursor:
            mode === 'pan' ? 'grab' : mode === 'transect' ? 'crosshair' : 'default',
          touchAction: 'none',
          userSelect: 'none',
        }}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={() => {
          drag.current = null
          setHover(null)
        }}
      >
        <g transform={`translate(${transform.tx} ${transform.ty}) scale(${transform.k})`}>
          {/* 含空值的格子 */}
          {Array.from({ length: grid.rows }, (_, i) =>
            Array.from({ length: grid.cols }, (_, j) => {
              const zs = [
                grid.z[i][j],
                grid.z[i][j + 1],
                grid.z[i + 1][j],
                grid.z[i + 1][j + 1],
              ]
              if (!zs.some((v) => v == null)) return null
              return (
                <rect
                  key={`${i}-${j}`}
                  x={j}
                  y={i}
                  width={1}
                  height={1}
                  fill="#eeeeea"
                />
              )
            }),
          )}
          {/* 悬停路径经过的格子 */}
          {hover &&
            hover.path.cells.map((ck) => {
              const [i, j] = ck.split(',').map(Number)
              return (
                <rect
                  key={`h${ck}`}
                  x={j}
                  y={i}
                  width={1}
                  height={1}
                  fill="rgba(255,200,0,0.25)"
                />
              )
            })}
          {/* 网格线 */}
          {Array.from({ length: grid.cols + 1 }, (_, j) => (
            <line
              key={`v${j}`}
              x1={j}
              y1={0}
              x2={j}
              y2={grid.rows}
              stroke="#d8d8d0"
              strokeWidth={0.02}
            />
          ))}
          {Array.from({ length: grid.rows + 1 }, (_, i) => (
            <line
              key={`h${i}`}
              x1={0}
              y1={i}
              x2={grid.cols}
              y2={i}
              stroke="#d8d8d0"
              strokeWidth={0.02}
            />
          ))}
          {/* 对比快照(修改前) */}
          {props.snapshot &&
            props.snapshot.paths.map((p, k) => (
              <path
                key={`snap${k}`}
                d={pathD(p)}
                fill="none"
                stroke="#999"
                strokeWidth={1.6}
                strokeDasharray="5 4"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          {/* 等高线 */}
          {props.levels.map((lv) => {
            const lc = props.contours.get(lv)
            if (!lc) return null
            const isSel = lv === sel
            return (
              <g key={`lv${lv}`}>
                {lc.paths.map((p, k) => {
                  const isHover = hover != null && hover.level === lv && hover.path === p
                  return (
                    <path
                      key={k}
                      d={pathD(p)}
                      fill="none"
                      stroke={
                        isHover ? '#ff8c00' : isSel ? '#d62728' : '#4a6fa5'
                      }
                      strokeWidth={isHover ? 3 : isSel ? 2.2 : 1}
                      vectorEffect="non-scaling-stroke"
                      opacity={isSel || isHover ? 1 : 0.75}
                    />
                  )
                })}
              </g>
            )
          })}
          {/* 鞍部格标记(仅选中标高) */}
          {selContours?.saddles.map((s) => (
            <g
              key={`sd${s.i}-${s.j}`}
              onClick={(e) => {
                e.stopPropagation()
                props.onInspectSaddle(s.i, s.j)
              }}
              style={{ cursor: 'pointer' }}
            >
              <rect
                x={s.j + 0.5 - 0.16}
                y={s.i + 0.5 - 0.16}
                width={0.32}
                height={0.32}
                fill={s.flipped ? '#e6550d' : '#fdd49e'}
                stroke="#e6550d"
                strokeWidth={0.03}
                transform={`rotate(45 ${s.j + 0.5} ${s.i + 0.5})`}
              />
              <title>鞍部格(两种接法),点击查看</title>
            </g>
          ))}
          {/* 测线 */}
          {props.transect && (
            <g>
              <line
                x1={props.transect.p0.x}
                y1={props.transect.p0.y}
                x2={props.transect.p1.x}
                y2={props.transect.p1.y}
                stroke="#222"
                strokeWidth={1.8}
                strokeDasharray="7 4"
                vectorEffect="non-scaling-stroke"
              />
              {[
                { p: props.transect.p0, label: 'A' },
                { p: props.transect.p1, label: 'B' },
              ].map(({ p, label }) => (
                <g key={label}>
                  <circle cx={p.x} cy={p.y} r={0.14} fill="white" stroke="#222" strokeWidth={0.04} />
                  <text x={p.x} y={p.y - 0.25} textAnchor="middle" fontSize={0.4} fontWeight="bold">
                    {label}
                  </text>
                </g>
              ))}
              {props.crossings.map((c) => (
                <circle
                  key={c.id}
                  cx={c.x}
                  cy={c.y}
                  r={props.hoverCrossing === c.id ? 0.16 : 0.1}
                  fill={c.level === sel ? '#d62728' : '#4a6fa5'}
                  stroke="white"
                  strokeWidth={0.03}
                  style={{ cursor: 'pointer' }}
                  onMouseEnter={() => props.setHoverCrossing(c.id)}
                  onMouseLeave={() => props.setHoverCrossing(null)}
                >
                  <title>{`过 ${c.level} m 等高线`}</title>
                </circle>
              ))}
              {hoverPtOnTransect && (
                <circle
                  cx={hoverPtOnTransect.x}
                  cy={hoverPtOnTransect.y}
                  r={0.13}
                  fill="none"
                  stroke="#c000c0"
                  strokeWidth={0.05}
                />
              )}
            </g>
          )}
          {/* 格点 */}
          {grid.z.map((row, r) =>
            row.map((v, c) => {
              const isSelNode =
                props.selectedNode?.r === r && props.selectedNode?.c === c
              return (
                <g key={`n${r}-${c}`}>
                  {isSelNode && (
                    <circle cx={c} cy={r} r={0.2} fill="none" stroke="#ff8c00" strokeWidth={0.05} />
                  )}
                  <circle
                    cx={c}
                    cy={r}
                    r={0.06}
                    fill={v == null ? 'white' : '#555'}
                    stroke="#888"
                    strokeWidth={0.02}
                  />
                  <text
                    x={c + 0.09}
                    y={r - 0.09}
                    fontSize={0.26}
                    fill={v == null ? '#bbb' : '#777'}
                  >
                    {v == null ? '空' : v}
                  </text>
                </g>
              )
            }),
          )}
        </g>
      </svg>
      {hover && (
        <div
          style={{
            position: 'fixed',
            left: hover.clientX + 14,
            top: hover.clientY + 10,
            background: 'rgba(30,30,30,0.92)',
            color: 'white',
            padding: '6px 10px',
            borderRadius: 6,
            fontSize: 12,
            pointerEvents: 'none',
            maxWidth: 320,
            zIndex: 10,
          }}
        >
          <div>
            <b>标高 {hover.level} m</b> · {hover.path.closed ? '闭环' : '开线'} ·
            经过 {hover.path.cells.length} 格
          </div>
          <div style={{ color: '#ccc' }}>
            {hover.path.cells
              .slice(0, 10)
              .map((ck) => {
                const [i, j] = ck.split(',').map(Number)
                return `(${i + 1}行,${j + 1}列)`
              })
              .join(' → ')}
            {hover.path.cells.length > 10 ? ' → …' : ''}
          </div>
        </div>
      )}
    </div>
  )
}

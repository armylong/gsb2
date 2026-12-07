import React, { useRef } from 'react'
import { Crossing } from './contour'

interface Props {
  samples: (number | null)[] // 沿测线等距采样, null = 出界或空值
  lengthM: number // 测线总长(米)
  levels: number[]
  selectedLevel: number | null
  crossings: Crossing[]
  hoverCrossing: number | null
  setHoverCrossing: (id: number | null) => void
  onHoverT: (t: number | null) => void
}

const W = 920
const H = 240
const ML = 56
const MR = 46
const MT = 16
const MB = 34

export default function ProfileView(props: Props) {
  const ref = useRef<SVGSVGElement>(null)
  const { samples, lengthM } = props
  const valid = samples.filter((v): v is number => v != null)
  if (samples.length === 0) return null

  const zMin = Math.min(...valid, ...(props.levels.length ? props.levels : [0]))
  const zMax = Math.max(...valid, ...(props.levels.length ? props.levels : [1]))
  const pad = Math.max(10, (zMax - zMin) * 0.08)
  const y0 = zMin - pad
  const y1 = zMax + pad
  const X = (t: number) => ML + t * (W - ML - MR)
  const Y = (z: number) => MT + (1 - (z - y0) / (y1 - y0)) * (H - MT - MB)

  // 把剖面按 null 断开成若干段
  const polys: string[] = []
  let cur: string[] = []
  samples.forEach((v, k) => {
    const t = k / (samples.length - 1)
    if (v == null) {
      if (cur.length > 1) polys.push(cur.join(' '))
      cur = []
    } else {
      cur.push(`${X(t).toFixed(1)},${Y(v).toFixed(1)}`)
    }
  })
  if (cur.length > 1) polys.push(cur.join(' '))

  const onMove = (e: React.MouseEvent) => {
    const rect = ref.current!.getBoundingClientRect()
    const sx = ((e.clientX - rect.left) / rect.width) * W
    const t = (sx - ML) / (W - ML - MR)
    props.onHoverT(t >= 0 && t <= 1 ? t : null)
  }

  const zAt = (t: number): number | null => {
    const f = t * (samples.length - 1)
    const k = Math.round(f)
    return samples[k] ?? null
  }

  return (
    <svg
      ref={ref}
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: '100%', background: 'white', border: '1px solid #ccc' }}
      onMouseMove={onMove}
      onMouseLeave={() => props.onHoverT(null)}
    >
      {/* 坐标轴 */}
      <line x1={ML} y1={H - MB} x2={W - MR} y2={H - MB} stroke="#333" strokeWidth={1} />
      <line x1={ML} y1={MT} x2={ML} y2={H - MB} stroke="#333" strokeWidth={1} />
      <text x={(ML + W - MR) / 2} y={H - 8} textAnchor="middle" fontSize={12} fill="#333">
        沿测线距离(m),A → B,全长 {lengthM.toFixed(0)} m
      </text>
      <text x={14} y={(MT + H - MB) / 2} fontSize={12} fill="#333" transform={`rotate(-90 14 ${(MT + H - MB) / 2})`} textAnchor="middle">
        高程(m)
      </text>
      {/* 标高水平线 */}
      {props.levels.map((lv) => (
        <g key={lv}>
          <line
            x1={ML}
            y1={Y(lv)}
            x2={W - MR}
            y2={Y(lv)}
            stroke={lv === props.selectedLevel ? '#d62728' : '#9db4d0'}
            strokeWidth={lv === props.selectedLevel ? 1.4 : 0.8}
            strokeDasharray="5 4"
          />
          <text x={W - MR + 4} y={Y(lv) + 4} fontSize={11} fill={lv === props.selectedLevel ? '#d62728' : '#4a6fa5'}>
            {lv}
          </text>
        </g>
      ))}
      {/* 剖面线(空值/出界处断开) */}
      {polys.map((pts, k) => (
        <polyline key={k} points={pts} fill="none" stroke="#2c7fb8" strokeWidth={2} />
      ))}
      {valid.length < samples.length && (
        <text x={ML + 6} y={MT + 14} fontSize={11} fill="#999">
          (剖面中断处 = 测线出界或跨过空值)
        </text>
      )}
      {/* 过等高线的落点 */}
      {props.crossings.map((c) => {
        const z = zAt(c.t)
        return (
          <g key={c.id}>
            <line
              x1={X(c.t)}
              y1={MT}
              x2={X(c.t)}
              y2={H - MB}
              stroke={c.level === props.selectedLevel ? '#d62728' : '#4a6fa5'}
              strokeWidth={props.hoverCrossing === c.id ? 2.4 : 1}
              opacity={0.65}
            />
            {z != null && (
              <circle
                cx={X(c.t)}
                cy={Y(z)}
                r={props.hoverCrossing === c.id ? 6 : 4}
                fill={c.level === props.selectedLevel ? '#d62728' : '#4a6fa5'}
                stroke="white"
                strokeWidth={1}
                style={{ cursor: 'pointer' }}
                onMouseEnter={() => props.setHoverCrossing(c.id)}
                onMouseLeave={() => props.setHoverCrossing(null)}
              />
            )}
          </g>
        )
      })}
    </svg>
  )
}

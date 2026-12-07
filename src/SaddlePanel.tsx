import React from 'react'
import { Pt, SaddleInfo } from './contour'

interface Props {
  saddle: SaddleInfo
  onFlip: (i: number, j: number) => void
  onReset: (i: number, j: number) => void
  onClose: () => void
}

// 单元格内两种接法的示意图(实线=当前,虚线=另一种)
export default function SaddlePanel({ saddle, onFlip, onReset, onClose }: Props) {
  const { tl, tr, bl, br, level, center, centerHigh, caseId, flipped } = saddle
  const S = 150
  const P = 34 // 边距,放角点注记
  const X = (fx: number) => P + fx * (S - 2 * P)
  const Y = (fy: number) => P + fy * (S - 2 * P)

  const edgeT = (za: number, zb: number) => {
    const d = zb - za
    if (d === 0) return 0.5
    return Math.min(1, Math.max(0, (level - za) / d))
  }
  const T: Pt = { x: edgeT(tl, tr), y: 0 }
  const R: Pt = { x: 1, y: edgeT(tr, br) }
  const B: Pt = { x: edgeT(bl, br), y: 1 }
  const L: Pt = { x: 0, y: edgeT(tl, bl) }

  // 接法一(绕 TL/BR 两角):T-L 与 R-B;接法二(绕 TR/BL 两角):T-R 与 B-L
  const optA: [Pt, Pt][] = [
    [T, L],
    [R, B],
  ]
  const optB: [Pt, Pt][] = [
    [T, R],
    [B, L],
  ]
  // 与 contour.ts 相同的判定:当前是否采用 optA
  let centerAsHigh = flipped ? !centerHigh : centerHigh
  if (caseId === 10) centerAsHigh = !centerAsHigh
  const currentIsA = centerAsHigh

  const corner = (fx: number, fy: number, v: number, name: string) => {
    const high = v >= level
    return (
      <g key={name}>
        <circle cx={X(fx)} cy={Y(fy)} r={5} fill={high ? '#222' : 'white'} stroke="#222" strokeWidth={1.4} />
        <text
          x={X(fx) + (fx === 0 ? -6 : 6)}
          y={Y(fy) + (fy === 0 ? -8 : 14)}
          textAnchor={fx === 0 ? 'end' : 'start'}
          fontSize={12}
          fill={high ? '#000' : '#777'}
          fontWeight={v === level ? 'bold' : 'normal'}
        >
          {name} {v}
          {v === level ? ' (=标高,按高侧计)' : ''}
        </text>
      </g>
    )
  }

  const drawOpt = (opt: [Pt, Pt][], current: boolean) =>
    opt.map(([a, b], k) => (
      <line
        key={`${current}-${k}`}
        x1={X(a.x)}
        y1={Y(a.y)}
        x2={X(b.x)}
        y2={Y(b.y)}
        stroke={current ? '#d62728' : '#999'}
        strokeWidth={current ? 3 : 1.6}
        strokeDasharray={current ? undefined : '5 4'}
      />
    ))

  const hasExact = [tl, tr, bl, br].some((v) => v === level)

  return (
    <div style={{ border: '1px solid #e6550d', borderRadius: 8, padding: 10, background: '#fffaf5' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <b>
          鞍部格({saddle.i + 1}行,{saddle.j + 1}列)· 标高 {level} m
        </b>
        <button onClick={onClose}>关闭</button>
      </div>
      <div style={{ display: 'flex', gap: 12, marginTop: 8 }}>
        <svg width={S} height={S} style={{ background: 'white', border: '1px solid #ddd', flexShrink: 0 }}>
          <rect x={X(0)} y={Y(0)} width={X(1) - X(0)} height={Y(1) - Y(0)} fill="none" stroke="#bbb" />
          {drawOpt(optA, currentIsA)}
          {drawOpt(optB, !currentIsA)}
          {corner(0, 0, tl, '左上')}
          {corner(1, 0, tr, '右上')}
          {corner(0, 1, bl, '左下')}
          {corner(1, 1, br, '右下')}
        </svg>
        <div style={{ fontSize: 13, lineHeight: 1.7 }}>
          <div>
            四角高低交错(两高两低对角分布),单看四条边无法确定中心属于哪一侧,
            <b>两种连法都合理</b>。
          </div>
          <div>
            默认规则:四角均值 = ({tl}+{tr}+{bl}+{br})/4 = <b>{center.toFixed(1)}</b>
            {centerHigh ? ' ≥ ' : ' < '} {level},中心按「{centerHigh ? '高' : '低'}」侧处理,
            所以等高线绕过两个{centerHigh ? '高' : '低'}角(实线)。
          </div>
          {hasExact && (
            <div style={{ color: '#a05000' }}>
              有角点高程恰好等于标高,按统一约定(≥ 记为高侧)处理,相邻格共边落点仍一致。
            </div>
          )}
          <div style={{ marginTop: 6 }}>
            <button onClick={() => onFlip(saddle.i, saddle.j)}>
              切换为另一种接法
            </button>{' '}
            {flipped && (
              <button onClick={() => onReset(saddle.i, saddle.j)}>恢复默认</button>
            )}
          </div>
          <div style={{ color: '#888', fontSize: 12, marginTop: 4 }}>
            切换后注意山口两侧:等高线会在「各自成环/分开」与「相连通过」之间变化。
          </div>
        </div>
      </div>
    </div>
  )
}

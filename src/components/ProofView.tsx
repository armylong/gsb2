// 校样视图：把文本按字距规则排成 SVG 点阵字形，可点选相邻两字查看字对
import type { FontDef, LetterDef, RuleSet } from '../kerning/types'
import { CELL, EM, FALLBACK_ADVANCE, positionChars } from '../kerning/engine'

export interface Selection {
  a: number
  b: number
}

export function GlyphShape({
  def,
  ch,
  fill,
}: {
  def: LetterDef | undefined
  ch: string
  fill: string
}) {
  if (ch === ' ') return null
  if (!def) {
    return (
      <rect
        x={2}
        y={2}
        width={FALLBACK_ADVANCE - 4}
        height={EM - 4}
        fill="none"
        stroke={fill}
        strokeDasharray="4 3"
        strokeWidth={2}
      />
    )
  }
  const rects: JSX.Element[] = []
  def.rows.forEach((row, r) => {
    ;[...row].forEach((c, i) => {
      if (c === '#')
        rects.push(<rect key={`${r}-${i}`} x={i * CELL} y={r * CELL} width={CELL} height={CELL} />)
    })
  })
  return <g fill={fill}>{rects}</g>
}

interface ProofViewProps {
  label: string
  text: string
  font: FontDef
  /** null = 默认字距（全 0） */
  rs: RuleSet | null
  fontSize?: number
  selection?: Selection | null
  onGlyphClick?: (index: number) => void
  /** 试用规则命中的字对：pair 起始下标 → 类型 */
  marks?: Map<number, 'changed' | 'masked'>
}

export function ProofView({
  label,
  text,
  font,
  rs,
  fontSize = 56,
  selection,
  onGlyphClick,
  marks,
}: ProofViewProps) {
  const pos = positionChars(text, font, rs)
  const scale = fontSize / EM
  const pad = 10
  const totalUnits = pos.length ? pos[pos.length - 1].x + pos[pos.length - 1].advance : 0
  const width = Math.max(totalUnits * scale + pad * 2, 80)
  const height = fontSize + pad * 2 + 26

  const clampIdx = (i: number) => Math.min(Math.max(i, 0), pos.length - 1)
  const selPair =
    selection && pos.length && selection.b === selection.a + 1 && selection.b < pos.length
      ? selection
      : null
  const selKern = selPair && rs ? pos[selPair.b].kernBefore : 0
  const selX = selPair ? pad + pos[selPair.b].x * scale : 0

  return (
    <div className="proof">
      <div className="proof-label">
        {label}
        {rs ? '' : '（所有字对字距为 0）'}
      </div>
      <svg width={width} height={height} className="proof-svg">
        <g transform={`translate(${pad},${pad}) scale(${scale})`}>
          {selection && pos.length > 0 && pos[clampIdx(selection.a)] && (
            <rect
              x={pos[clampIdx(selection.a)].x - 3}
              y={-6}
              width={
                pos[clampIdx(selection.b)].x +
                pos[clampIdx(selection.b)].advance -
                pos[clampIdx(selection.a)].x +
                6
              }
              height={EM + 12}
              fill="#ffe58f"
              rx={4}
            />
          )}
          {pos.map((p, i) => (
            <g key={i} transform={`translate(${p.x},0)`}>
              <GlyphShape
                def={font.find((l) => l.ch === p.ch)}
                ch={p.ch}
                fill={rs ? '#1a1a1a' : '#9a9a9a'}
              />
              {onGlyphClick && (
                <rect
                  x={-2}
                  y={-6}
                  width={p.advance + 4}
                  height={EM + 12}
                  fill="transparent"
                  style={{ cursor: 'pointer' }}
                  onClick={() => onGlyphClick(i)}
                >
                  <title>{p.ch === ' ' ? '空格' : p.ch}（点选，再点相邻字组成字对）</title>
                </rect>
              )}
            </g>
          ))}
          {marks &&
            [...marks].map(([i, kind]) =>
              pos[i] && pos[i + 1] ? (
                <rect
                  key={i}
                  x={pos[i].x}
                  y={EM + 8}
                  width={pos[i + 1].x + pos[i + 1].advance - pos[i].x}
                  height={5}
                  fill={kind === 'changed' ? '#fa8c16' : '#722ed1'}
                />
              ) : null,
            )}
        </g>
        {selPair && (
          <g>
            <line
              x1={selX}
              y1={pad + fontSize + 2}
              x2={selX}
              y2={pad + fontSize + 14}
              stroke="#d4380d"
              strokeWidth={1.5}
            />
            <text x={selX + 5} y={pad + fontSize + 15} fontSize={12} fill="#d4380d">
              字距 {selKern}
            </text>
          </g>
        )}
      </svg>
      {marks && marks.size > 0 && (
        <div className="legend">
          <span className="chip chip-changed" /> 试用规则会改变的字对
          <span className="chip chip-masked" /> 被单独规则盖住的字对
        </div>
      )}
    </div>
  )
}

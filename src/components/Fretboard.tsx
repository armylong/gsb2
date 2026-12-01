import { Tuning, pitchName } from '../lib/model'

export interface Marker {
  string: number
  fret: number
  kind: 'available' | 'selected' | 'candidate' | 'held'
  label?: string
}

const KIND_STYLE: Record<Marker['kind'], { fill: string; stroke: string; dash?: string; text: string }> = {
  available: { fill: '#ffffff', stroke: '#94a3b8', text: '#64748b' },
  selected: { fill: '#2563eb', stroke: '#1d4ed8', text: '#ffffff' },
  candidate: { fill: '#dc2626', stroke: '#b91c1c', text: '#ffffff' },
  held: { fill: '#fff7ed', stroke: '#f59e0b', dash: '4 3', text: '#b45309' },
}

interface Props {
  tuning: Tuning
  markers: Marker[]
}

/** 四弦指板示意图: 横线为弦(1弦最低在最下), 竖线为品 */
export function Fretboard({ tuning, markers }: Props) {
  const maxFret = Math.max(1, ...tuning.strings.map((s) => s.maxFret))
  const fretW = 64
  const nutX = 96
  const topY = 36
  const stringGap = 34
  const n = tuning.strings.length
  const width = nutX + maxFret * fretW + 30
  const height = topY + n * stringGap + 34
  const yOf = (s: number) => topY + (n - 1 - s) * stringGap // 1弦(索引0)画在最下
  const xOf = (fret: number) => (fret === 0 ? nutX - 26 : nutX + (fret - 0.5) * fretW)

  return (
    <svg width={width} height={height} className="fretboard" role="img" aria-label="指板图">
      {/* 品丝 */}
      {Array.from({ length: maxFret + 1 }, (_, f) => (
        <line
          key={`fret-${f}`}
          x1={nutX + f * fretW}
          y1={topY - 12}
          x2={nutX + f * fretW}
          y2={topY + (n - 1) * stringGap + 12}
          stroke={f === 0 ? '#334155' : '#cbd5e1'}
          strokeWidth={f === 0 ? 5 : 1.5}
        />
      ))}
      {/* 品号 */}
      {Array.from({ length: maxFret }, (_, f) => (
        <text
          key={`fn-${f}`}
          x={nutX + (f + 0.5) * fretW}
          y={height - 8}
          textAnchor="middle"
          fontSize={11}
          fill="#94a3b8"
        >
          {f + 1}
        </text>
      ))}
      {/* 弦 */}
      {tuning.strings.map((s, i) => (
        <g key={`str-${i}`}>
          <line
            x1={nutX - 40}
            y1={yOf(i)}
            x2={nutX + maxFret * fretW}
            y2={yOf(i)}
            stroke="#475569"
            strokeWidth={1.2 + (n - 1 - i) * 0.35}
          />
          <text x={8} y={yOf(i) + 4} fontSize={12} fill="#334155">
            {i + 1}弦 {pitchName(s.open)}
          </text>
        </g>
      ))}
      {/* 标记 */}
      {markers.map((m, idx) => {
        const st = KIND_STYLE[m.kind]
        const cx = xOf(m.fret)
        const cy = yOf(m.string)
        return (
          <g key={`mk-${idx}`}>
            <circle
              cx={cx}
              cy={cy}
              r={m.kind === 'held' ? 13 : 11}
              fill={st.fill}
              stroke={st.stroke}
              strokeWidth={2}
              strokeDasharray={st.dash}
            />
            {m.label && (
              <text x={cx} y={cy + 3.5} textAnchor="middle" fontSize={9.5} fill={st.text} fontWeight={600}>
                {m.label}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

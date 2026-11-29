// 窄框换行预览：默认 / 调整后两种排法并排，换行边界不算字对
import { useState } from 'react'
import type { FontDef, RuleSet } from '../kerning/types'
import { EM, layoutLines } from '../kerning/engine'
import type { LaidLine } from '../kerning/engine'
import { GlyphShape } from './ProofView'

export function NarrowFrame({
  text,
  font,
  rs,
}: {
  text: string
  font: FontDef
  rs: RuleSet
}) {
  const [maxW, setMaxW] = useState(300)
  const scale = 0.34
  const defLines = layoutLines(text, font, null, maxW)
  const adjLines = layoutLines(text, font, rs, maxW)

  const renderLines = (lines: LaidLine[], adjusted: boolean) => (
    <div className="frame" style={{ width: maxW * scale + 12 }}>
      {lines.map((line, li) => (
        <svg key={li} width={maxW * scale + 12} height={(EM + 18) * scale} className="frame-line">
          <g transform={`translate(6,6) scale(${scale})`}>
            {line.chars.map((c, ci) => (
              <g key={ci} transform={`translate(${c.x},0)`}>
                <GlyphShape
                  def={font.find((l) => l.ch === c.ch)}
                  ch={c.ch}
                  fill={adjusted ? '#1a1a1a' : '#9a9a9a'}
                />
                {adjusted && c.kernBefore !== 0 && (
                  <rect x={-4} y={EM + 4} width={7} height={7} fill="#d4380d">
                    <title>{`生效字距 ${c.kernBefore}`}</title>
                  </rect>
                )}
                {c.breakBefore && (
                  <rect x={-4} y={-12} width={7} height={7} fill="#0958d9">
                    <title>换行边界：与上一行末字不构成字对，字距为 0</title>
                  </rect>
                )}
              </g>
            ))}
          </g>
        </svg>
      ))}
    </div>
  )

  const pairSummary: string[] = []
  adjLines.forEach((line, li) => {
    line.chars.forEach((c, ci) => {
      if (ci === 0) return
      const p = line.chars[ci - 1]
      if (p.ch !== ' ' && c.ch !== ' ' && c.kernBefore !== 0)
        pairSummary.push(`行${li + 1} ${p.ch}·${c.ch} ${c.kernBefore}`)
    })
  })
  const breakCount = adjLines.reduce((n, l) => n + l.chars.filter((c) => c.breakBefore).length, 0)

  return (
    <div className="panel">
      <h3>窄框换行预览</h3>
      <div className="hint">
        红块 = 生效的字距（悬停看数值）；蓝块 = 长词被拆开换行的边界，上一行末字与下一行首字不算一对。
      </div>
      <label className="row">
        框宽 {maxW} 单位
        <input
          type="range"
          min={150}
          max={640}
          step={10}
          value={maxW}
          onChange={(e) => setMaxW(Number(e.target.value))}
        />
      </label>
      <div className="frames">
        <div>
          <div className="proof-label">默认字距</div>
          {renderLines(defLines, false)}
        </div>
        <div>
          <div className="proof-label">调整后</div>
          {renderLines(adjLines, true)}
        </div>
      </div>
      <div className="hint">
        调整后框内生效字距 {pairSummary.length} 处
        {pairSummary.length > 0 && `：${pairSummary.slice(0, 12).join('；')}`}
        {pairSummary.length > 12 && ' …'}
        {breakCount > 0 && `。${breakCount} 处换行边界未计字距`}
      </div>
    </div>
  )
}

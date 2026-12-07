import { useEffect, useRef, useState } from 'react'
import type { Layout } from '../lib/layout'
import type { DecodeResult, SegmentFinding } from '../lib/decode'

/**
 * 放大图：把标签横向的一段摊开，按打印机像素格子画。
 * 三条轨道：
 *  1. 原始条纹——连续的理论几何，边界可能是小数；
 *  2. 整像素——每个像素格按栅格黑白填色，格线显露；
 *  3. 读回——黑段宽度与宽/窄判定。
 * 顶部刻度按像素编号，报告里的 x=…px 可在这里对上。
 */

interface ZoomChartProps {
  layout: Layout
  result: DecodeResult
  focusStartPx: number
  focusSpanPx: number
  selectedFinding: SegmentFinding | null
  selectedDigit: number | null
  onFocusChange: (start: number, span: number) => void
  onPickFinding: (finding: SegmentFinding | null) => void
  onPickDigit: (digit: number) => void
}

const HEIGHT = 300
const RULE_Y = 40
const IDEAL_Y = 82
const PIXEL_Y = 148
const READ_Y = 214
const BAR_H = 40

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n))
}

/** 把刻度间隔取成 1/2/5/10/20…，让标签在屏上至少隔开约 44px。 */
function niceStep(pxPerUnit: number): number {
  const raw = 44 / pxPerUnit
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-6))))
  for (const m of [1, 2, 5, 10]) {
    if (pow * m >= raw) return Math.max(1, pow * m)
  }
  return Math.max(1, pow * 10)
}

export function ZoomChart({
  layout,
  result,
  focusStartPx,
  focusSpanPx,
  selectedFinding,
  selectedDigit,
  onFocusChange,
  onPickFinding,
  onPickDigit,
}: ZoomChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(560)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w) setWidth(w)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const labelW = layout.labelWidthPx
  const span = Math.min(Math.max(1, focusSpanPx), labelW)
  const start = clamp(focusStartPx, 0, Math.max(0, labelW - span))
  const x = (px: number) => ((px - start) / span) * width
  const cellW = width / span

  const midRow = Math.floor((layout.barTopPx + layout.barBottomPx) / 2)
  const pixels: { left: number; w: number; black: boolean; px: number }[] = []
  for (let px = Math.floor(start); px < Math.ceil(start + span); px++) {
    if (px < 0 || px >= labelW) continue
    pixels.push({
      left: x(px),
      w: cellW,
      black: layout.raster[midRow * labelW + px] === 0,
      px,
    })
  }

  const step = niceStep(width / span)
  const firstTick = Math.ceil(start / step) * step
  const ticks: number[] = []
  for (let px = firstTick; px <= start + span; px += step) ticks.push(px)

  const selectedItem = selectedFinding
    ? layout.elements.find((item) => item.element.index === selectedFinding.elementIndex) ?? null
    : null

  const focusPx = selectedFinding
    ? selectedFinding.positionPx
    : selectedDigit !== null
      ? (result.perDigit[selectedDigit]?.startPx ?? null)
      : null

  const zoomBy = (factor: number) => {
    const center = start + span / 2
    const nextSpan = clamp(Math.round(span * factor), 20, labelW)
    const nextStart = clamp(Math.round(center - nextSpan / 2), 0, Math.max(0, labelW - nextSpan))
    onFocusChange(nextStart, nextSpan)
  }

  return (
    <div className="zoom-chart" ref={wrapRef}>
      <div className="zoom-chart__bar">
        <span className="zoom-chart__title">放大图</span>
        <span className="zoom-chart__range">
          x {start}–{start + span}px · 1px≈{cellW.toFixed(1)} 屏 px
        </span>
        <div className="zoom-chart__buttons">
          <button type="button" onClick={() => zoomBy(0.5)} aria-label="放大">
            ＋
          </button>
          <button type="button" onClick={() => zoomBy(2)} aria-label="缩小">
            －
          </button>
          <button type="button" onClick={() => onFocusChange(0, labelW)}>
            整条
          </button>
        </div>
      </div>

      <svg width={width} height={HEIGHT} className="zoom-chart__svg" role="img" aria-label="条码放大图">
        <line x1="0" y1={RULE_Y} x2={width} y2={RULE_Y} className="zoom-rule" />
        {ticks.map((px) => (
          <g key={`tick-${px}`}>
            <line x1={x(px)} y1={RULE_Y - 6} x2={x(px)} y2={RULE_Y + 4} className="zoom-tick" />
            <text x={x(px) + 3} y={RULE_Y - 10} className="zoom-tick__label">
              {px}
            </text>
          </g>
        ))}

        <text x="0" y={IDEAL_Y - 6} className="zoom-caption">
          原始条纹边界（连续）
        </text>
        {layout.elements.map((item) => {
          if (item.element.kind !== 'bar') return null
          const x0 = x(item.idealStartPx)
          const x1 = x(item.idealEndPx)
          if (x1 < 0 || x0 > width) return null
          const isSelected = selectedFinding?.elementIndex === item.element.index
          return (
            <rect
              key={`ideal-${item.element.index}`}
              x={x0}
              y={IDEAL_Y}
              width={Math.max(1, x1 - x0)}
              height={BAR_H}
              className={`zoom-ideal${isSelected ? ' is-selected' : ''}`}
            />
          )
        })}
        {layout.elements.map((item) => {
          const edge = x(item.idealStartPx)
          if (edge < 0 || edge > width) return null
          return <line key={`drop-${item.element.index}`} x1={edge} y1={IDEAL_Y + BAR_H} x2={edge} y2={PIXEL_Y} className="zoom-edge-drop" />
        })}
        {selectedItem && (
          <rect
            x={x(selectedItem.idealStartPx) - 1}
            y={IDEAL_Y - 4}
            width={Math.max(2, x(selectedItem.idealEndPx) - x(selectedItem.idealStartPx) + 2)}
            height={BAR_H + 8}
            className="zoom-pick"
          />
        )}

        <text x="0" y={PIXEL_Y - 6} className="zoom-caption">
          落整像素（每格一个打印像素）
        </text>
        {pixels.map((cell) => (
          <rect
            key={`px-${cell.px}`}
            x={cell.left}
            y={PIXEL_Y}
            width={Math.max(0.5, cell.w)}
            height={BAR_H}
            className={cell.black ? 'zoom-pixel zoom-pixel--black' : 'zoom-pixel zoom-pixel--white'}
          />
        ))}
        {pixels
          .filter((cell) => cell.px % 5 === 0)
          .map((cell) => (
            <line key={`grid-${cell.px}`} x1={cell.left} y1={PIXEL_Y} x2={cell.left} y2={PIXEL_Y + BAR_H} className="zoom-grid" />
          ))}

        <text x="0" y={READ_Y - 6} className="zoom-caption">
          读回的黑段（下方数字为像素宽度）
        </text>
        {result.runs
          .filter((run) => run.value === 0)
          .map((run, i) => {
            // 只画落在当前窗口内的部分，窗口外由裁剪处理
            const x0 = x(run.startPx)
            const x1 = x(run.endPx)
            if (x1 < 0 || x0 > width) return null
            const narrow = result.classify ? run.widthPx < result.classify.thresholdPx : false
            return (
              <g key={`read-${i}`}>
                <rect
                  x={x0}
                  y={READ_Y}
                  width={Math.max(1, x1 - x0)}
                  height={BAR_H}
                  className={`zoom-read zoom-read--${narrow ? 'narrow' : 'wide'}`}
                />
                <text x={(x0 + x1) / 2} y={READ_Y + BAR_H + 14} textAnchor="middle" className="zoom-read__label">
                  {run.widthPx}
                </text>
              </g>
            )
          })}

        {focusPx !== null && (
          <line x1={x(focusPx)} y1={IDEAL_Y - 12} x2={x(focusPx)} y2={READ_Y + BAR_H + 2} className="zoom-focus" />
        )}
        {result.failure && result.failure.positionPx !== null && (
          <line
            x1={x(result.failure.positionPx)}
            y1={RULE_Y}
            x2={x(result.failure.positionPx)}
            y2={READ_Y + BAR_H}
            className="zoom-fail"
          />
        )}
      </svg>

      <div className="zoom-chart__digits">
        {result.perDigit.map((read) => (
          <button
            key={read.digitIndex}
            type="button"
            className={`digit-chip${selectedDigit === read.digitIndex ? ' is-selected' : ''}${
              read.decodedDigit === null ? ' is-bad' : read.decodedDigit !== read.expectedDigit ? ' is-wrong' : ''
            }`}
            onClick={() => onPickDigit(read.digitIndex)}
            title={`第 ${read.digitIndex + 1} 位：条宽 ${read.px.join('/')}px，按窄/宽判成 ${read.classified.join('/')}`}
          >
            <span className="digit-chip__index">{read.digitIndex + 1}</span>
            <span className="digit-chip__value">{read.decodedDigit === null ? '?' : read.decodedDigit}</span>
            <span className="digit-chip__px">{read.px.join('·')}</span>
          </button>
        ))}
      </div>

      <div className="zoom-chart__foot">
        <label>
          <span>窗口起点</span>
          <input
            type="range"
            min={0}
            max={Math.max(0, labelW - span)}
            value={start}
            onChange={(e) => onFocusChange(Number(e.target.value), span)}
          />
        </label>
        {selectedFinding && (
          <button type="button" className="zoom-chart__clear" onClick={() => onPickFinding(null)}>
            取消定位：{selectedFinding.label}
          </button>
        )}
      </div>
    </div>
  )
}

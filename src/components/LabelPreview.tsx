import type { Layout } from '../lib/layout'

/**
 * 标签预览：实际比例缩到页面内，条码区按像素绘制，
 * 图上只用于屏幕检查，导出时不带任何标记。
 */
interface LabelPreviewProps {
  layout: Layout
  title: string
  accent: 'a' | 'b'
}

const PREVIEW_W = 560

export function LabelPreview({ layout, title, accent }: LabelPreviewProps) {
  const scale = PREVIEW_W / layout.labelWidthPx
  const height = layout.labelHeightPx * scale
  const midRow = Math.floor((layout.barTopPx + layout.barBottomPx) / 2)

  const bars: { x: number; w: number }[] = []
  let runStart: number | null = null
  for (let x = 0; x <= layout.labelWidthPx; x++) {
    const black = x < layout.labelWidthPx && layout.raster[midRow * layout.labelWidthPx + x] === 0
    if (black && runStart === null) runStart = x
    if (!black && runStart !== null) {
      bars.push({ x: runStart * scale, w: (x - runStart) * scale })
      runStart = null
    }
  }

  return (
    <div className={`label-preview label-preview--${accent}`}>
      <div className="label-preview__head">
        <span>{title}</span>
        <span className="label-preview__dim">
          {layout.spec.widthMm} × 12 mm · {layout.spec.dpi} dpi
        </span>
      </div>
      <svg
        viewBox={`0 0 ${PREVIEW_W} ${height}`}
        style={{ aspectRatio: `${layout.labelWidthPx} / ${layout.labelHeightPx}` }}
        className="label-preview__svg"
        role="img"
        aria-label={`${title} 标签预览`}
      >
        <rect x="0" y="0" width={PREVIEW_W} height={height} className="label-preview__paper" />
        {bars.map((bar, i) => (
          <rect key={i} x={bar.x} y={layout.barTopPx * scale} width={bar.w} height={(layout.barBottomPx - layout.barTopPx) * scale} className="label-preview__bar" />
        ))}
        {/* 留白边界只是屏幕上的参考虚线 */}
        <line x1={layout.marginPx * scale} y1="0" x2={layout.marginPx * scale} y2={height} className="label-preview__margin" />
        <line
          x1={(layout.labelWidthPx - layout.marginPx) * scale}
          y1="0"
          x2={(layout.labelWidthPx - layout.marginPx) * scale}
          y2={height}
          className="label-preview__margin"
        />
        <text x={PREVIEW_W / 2} y={height - 8} textAnchor="middle" className="label-preview__caption">
          {layout.code}
        </text>
      </svg>
      <div className="label-preview__foot">
        <span>留白 {layout.spec.marginMm} mm（{layout.marginPx}px）</span>
        <span>模宽 {layout.modulePx.toFixed(2)}px</span>
      </div>
    </div>
  )
}

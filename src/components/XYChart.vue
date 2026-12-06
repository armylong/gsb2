<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import ChartLegend, { type LegendItem } from './ChartLegend.vue'
import {
  state,
  sampleSet,
  trace,
  analysis,
  scalesResolved,
  refViews,
  overflow,
  probeIndex,
  probeSampleRead,
  seekIndex,
} from '../core/store'
import { PALETTE, signalAt } from '../core/signal'
import {
  Plot,
  prepareCanvas,
  linearMapping,
  equalMapping,
  drawAxes,
  niceStep,
  niceTicks,
  ticksWithStep,
  tickLabel,
  strokeXY,
  drawDots,
  diamond,
  crossMark,
  triangleUp,
  arrowHead,
  pill,
  warningPill,
  type Rect,
  type Mapping,
} from '../charts/draw'

const canvasRef = ref<HTMLCanvasElement | null>(null)
const wrapRef = ref<HTMLDivElement | null>(null)
let ro: ResizeObserver | null = null
let stopEffect: (() => void) | null = null
let lastPlot: Plot | null = null
let dragging = false

const legendItems: LegendItem[] = [
  { color: PALETTE.trace, label: '当前 XY 轨迹' },
  { color: PALETTE.ref, label: '参照', dash: true },
  { color: PALETTE.ch1, label: 'CH1 峰位', marker: 'diamond' },
  { color: PALETTE.ch2, label: 'CH2 峰位', marker: 'diamond' },
  { color: PALETTE.geometry, label: '截距点', marker: 'dot' },
  { color: PALETTE.bad, label: '漏峰', marker: 'cross' },
  { color: PALETTE.trace, label: '走向', marker: 'triangle' },
]

function render(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  const prepared = prepareCanvas(canvas)
  if (!prepared) return
  const { ctx, w, h } = prepared

  const ss = sampleSet.value
  const tr = trace.value
  const an = analysis.value
  const rsX = scalesResolved.value.xyX
  const rsY = scalesResolved.value.xyY
  const refs = refViews.value
  const psr = probeSampleRead.value
  const near = probeIndex.value

  const padL = 60
  const padR = 20
  const padT = 18
  const padB = 40
  // 可用区域（留给刻度文字与轴标题）
  const avail: Rect = {
    left: padL,
    top: padT,
    width: Math.max(60, w - padL - padR),
    height: Math.max(60, h - padT - padB),
  }

  const equal = state.scales.equalAspect
  let rect: Rect = avail
  let mapping: Mapping
  if (equal) {
    // 等比例：取两轴中更紧的比例，帧尺寸严格等于「范围 × 比例」并在可用区内居中。
    // 这样锁定的 min/max 就是坐标轴边框，超出范围的点在边框处被裁剪。
    const scale = Math.min(avail.width / (rsX.max - rsX.min), avail.height / (rsY.max - rsY.min))
    const frameW = (rsX.max - rsX.min) * scale
    const frameH = (rsY.max - rsY.min) * scale
    rect = {
      left: avail.left + (avail.width - frameW) / 2,
      top: avail.top + (avail.height - frameH) / 2,
      width: frameW,
      height: frameH,
    }
    mapping = equalMapping(rect, rsX.min, rsX.max, rsY.min, rsY.max)
  } else {
    mapping = linearMapping(rsX.min, rsX.max, rsY.min, rsY.max)
  }
  const plot = new Plot(ctx, rect, mapping)
  lastPlot = plot

  let xStep: number
  let yStep: number
  let xTicks: number[]
  let yTicks: number[]
  if (equal) {
    xStep = yStep = niceStep(Math.max(rsX.max - rsX.min, rsY.max - rsY.min), 6)
    xTicks = ticksWithStep(rsX.min, rsX.max, xStep)
    yTicks = ticksWithStep(rsY.min, rsY.max, yStep)
  } else {
    xStep = niceStep(rsX.max - rsX.min, 6)
    yStep = niceStep(rsY.max - rsY.min, 6)
    xTicks = niceTicks(rsX.min, rsX.max, 6)
    yTicks = niceTicks(rsY.min, rsY.max, 6)
  }
  drawAxes(plot, {
    xTicks,
    yTicks,
    xStep,
    yStep,
    xFormat: (v) => tickLabel(v, xStep),
    yFormat: (v) => tickLabel(v, yStep),
    xTitle: 'CH1 · u₁ / V',
    yTitle: 'CH2 · u₂ / V',
    yTitleX: rect.left - 44,
  })

  plot.clip()

  // 几何辅助：中心十字 + 截距点（课本椭圆量相位法）
  const geo = an.phase.geometry
  if (state.scales.geometry && geo) {
    const c1 = state.params.ch1.offset
    const c2 = state.params.ch2.offset
    ctx.save()
    ctx.strokeStyle = 'rgba(226,232,240,0.28)'
    ctx.lineWidth = 1
    ctx.setLineDash([5, 5])
    ctx.beginPath()
    ctx.moveTo(plot.X(c1), rect.top)
    ctx.lineTo(plot.X(c1), rect.top + rect.height)
    ctx.moveTo(rect.left, plot.Y(c2))
    ctx.lineTo(rect.left + rect.width, plot.Y(c2))
    ctx.stroke()
    ctx.restore()
    for (const q of geo.yCrossings.slice(0, 4)) {
      const px = plot.X(c1 + q.u)
      const py = plot.Y(c2 + q.v)
      diamond(ctx, px, py, 4.5, PALETTE.geometry, 'rgba(11,18,32,0.8)', 1.5)
    }
    for (const q of geo.xCrossings.slice(0, 4)) {
      const px = plot.X(c1 + q.u)
      const py = plot.Y(c2 + q.v)
      diamond(ctx, px, py, 4.5, PALETTE.geometry, 'rgba(11,18,32,0.8)', 1.5)
    }
  }

  // 参照轨迹
  for (const rv of refs) {
    strokeXY(plot, rv.trace.y1, rv.trace.y2, { color: PALETTE.ref, width: 1.7, dash: [7, 5], alpha: 0.85 })
  }

  // 理想 XY 轨迹
  if (state.scales.showIdeal) {
    strokeXY(plot, tr.y1, tr.y2, { color: PALETTE.trace, width: 1.1, alpha: 0.32 })
  }

  // 采样 XY 折线 + 样点
  strokeXY(plot, ss.y1, ss.y2, { color: PALETTE.trace, width: 2, alpha: 0.95 })
  if (ss.count <= 260) {
    drawDots(plot, ss.y1, ss.y2, 2.1, PALETTE.trace, 'rgba(11,18,32,0.9)', 1)
  }

  // 走向箭头（沿理想轨迹等参数位置）
  const arrowCount = 6
  for (let k = 0; k < arrowCount; k++) {
    const i = Math.floor(((k + 0.5) / arrowCount) * (tr.n - 1))
    const i0 = Math.max(0, i - 3)
    const i1 = Math.min(tr.n - 1, i + 3)
    const px = plot.X(tr.y1[i])
    const py = plot.Y(tr.y2[i])
    const ang = Math.atan2(plot.Y(tr.y2[i1]) - plot.Y(tr.y2[i0]), plot.X(tr.y1[i1]) - plot.X(tr.y1[i0]))
    arrowHead(ctx, px, py, ang, 6.5, PALETTE.trace, 0.85)
  }

  // 峰位映射到 XY：CH1 峰对应 x=DC1+A1，y 取同时刻 CH2 值；反之亦然
  if (state.scales.markers) {
    for (const au of an.audits) {
      const color = au.channel === 1 ? PALETTE.ch1 : PALETTE.ch2
      const drawnPeakIdx = new Set<number>()
      for (const row of au.rows) {
        const sp = row.sampledPeak
        if (sp && !drawnPeakIdx.has(sp.index)) {
          drawnPeakIdx.add(sp.index)
          triangleUp(ctx, plot.X(ss.y1[sp.index]), plot.Y(ss.y2[sp.index]), 4, color, color)
        }
      }
      for (const row of au.rows) {
        let pxV: number
        let pyV: number
        if (au.channel === 1) {
          pxV = row.idealValue
          pyV = signalAt(state.params.ch2, row.idealT)
        } else {
          pxV = signalAt(state.params.ch1, row.idealT)
          pyV = row.idealValue
        }
        const px = plot.X(pxV)
        const py = plot.Y(pyV)
        diamond(ctx, px, py, 5, color, 'rgba(11,18,32,0.5)', 1.5)
        if (row.status === 'missed') crossMark(ctx, px, py, 7.5, PALETTE.bad, 2.4)
        else if (row.status === 'weak') diamond(ctx, px, py, 9, PALETTE.warn, undefined, 1.3)
      }
    }
  }

  // 探针在 XY 上的对应点
  const idealPx = plot.X(psr.y1Ideal)
  const idealPy = plot.Y(psr.y2Ideal)
  const samplePx = plot.X(psr.y1Sample)
  const samplePy = plot.Y(psr.y2Sample)
  const nearPx = plot.X(ss.y1[near])
  const nearPy = plot.Y(ss.y2[near])

  ctx.save()
  ctx.strokeStyle = 'rgba(248,250,252,0.22)'
  ctx.lineWidth = 1
  ctx.setLineDash([3, 5])
  ctx.beginPath()
  ctx.moveTo(idealPx, rect.top)
  ctx.lineTo(idealPx, rect.top + rect.height)
  ctx.moveTo(rect.left, idealPy)
  ctx.lineTo(rect.left + rect.width, idealPy)
  ctx.stroke()
  ctx.restore()

  // 最近样点环
  ctx.beginPath()
  ctx.arc(nearPx, nearPy, 8, 0, Math.PI * 2)
  ctx.strokeStyle = 'rgba(220,231,245,0.9)'
  ctx.lineWidth = 1.4
  ctx.stroke()
  // 采样折线读数点
  ctx.beginPath()
  ctx.arc(samplePx, samplePy, 4, 0, Math.PI * 2)
  ctx.fillStyle = '#f8fafc'
  ctx.fill()
  ctx.strokeStyle = '#0b1220'
  ctx.lineWidth = 1.5
  ctx.stroke()
  // 理想点空心环
  ctx.beginPath()
  ctx.arc(idealPx, idealPy, 6, 0, Math.PI * 2)
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = 2
  ctx.stroke()

  plot.unclip()

  // 探针坐标标签（智能避让左右边界）
  const label = `#${near} t=${state.probeT.toFixed(3)}s  (${psr.y1Sample.toFixed(2)}, ${psr.y2Sample.toFixed(2)}) V`
  const labelW = 238
  const placeRight = idealPx < rect.left + rect.width - labelW - 10
  const lx = placeRight ? idealPx + 12 : idealPx - 12
  const ly = Math.max(rect.top + 14, Math.min(rect.top + rect.height - 14, idealPy - 14))
  pill(ctx, label, lx, ly, {
    align: placeRight ? 'left' : 'right',
    color: PALETTE.textStrong,
    border: 'rgba(248,250,252,0.35)',
  })

  const ov = overflow.value
  if (ov.xyX + ov.xyY > 0) {
    warningPill(plot, `XY 刻度外 ${ov.xyX + ov.xyY} 个样点已裁剪`)
  }
}

function eventPos(e: PointerEvent): { px: number; py: number } {
  const c = canvasRef.value
  if (!c) return { px: 0, py: 0 }
  const b = c.getBoundingClientRect()
  return { px: e.clientX - b.left, py: e.clientY - b.top }
}

function pickNearest(px: number, py: number): number {
  const plot = lastPlot
  const ss = sampleSet.value
  if (!plot) return probeIndex.value
  let best = 0
  let bestD = Infinity
  for (let i = 0; i < ss.count; i++) {
    const dx = plot.X(ss.y1[i]) - px
    const dy = plot.Y(ss.y2[i]) - py
    const d = dx * dx + dy * dy
    if (d < bestD) {
      bestD = d
      best = i
    }
  }
  return best
}

function onPointerDown(e: PointerEvent): void {
  dragging = true
  canvasRef.value?.setPointerCapture(e.pointerId)
  const { px, py } = eventPos(e)
  seekIndex(pickNearest(px, py))
}
function onPointerMove(e: PointerEvent): void {
  if (!dragging) return
  const { px, py } = eventPos(e)
  seekIndex(pickNearest(px, py))
}
function onPointerUp(): void {
  dragging = false
}

onMounted(() => {
  render()
  if (wrapRef.value) {
    ro = new ResizeObserver(() => render())
    ro.observe(wrapRef.value)
  }
  stopEffect = watchEffect(render)
})

onBeforeUnmount(() => {
  ro?.disconnect()
  stopEffect?.()
})
</script>

<template>
  <section class="card chart-card">
    <header class="card-head chart-head">
      <h2>② 两路互作坐标（XY / 李萨如图）</h2>
      <ChartLegend :items="legendItems" />
    </header>
    <div ref="wrapRef" class="chart-wrap">
      <canvas
        ref="canvasRef"
        class="chart-canvas"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @pointerleave="onPointerUp"
      ></canvas>
    </div>
    <footer class="chart-foot">
      <span class="chip-info">{{ state.scales.equalAspect ? '等比例坐标：椭圆角度不失真' : '独立坐标：椭圆几何可能被拉伸' }}</span>
      <span v-if="analysis.phase.geometry" class="chip-ok">
        截距法 |sinΔφ| ≈ {{ analysis.phase.geometry.phiAbs?.toFixed(1) ?? '—' }}°
      </span>
      <span class="hint-text">点击/拖动轨迹，探针吸附到最近样点并与左图同步</span>
    </footer>
  </section>
</template>

<style scoped>
.chart-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.chart-head {
  flex-wrap: wrap;
  gap: 6px 14px;
}
.chart-wrap {
  position: relative;
  height: 420px;
  min-height: 300px;
}
.chart-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  cursor: crosshair;
  touch-action: none;
}
.chart-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 14px 10px;
  border-top: 1px solid var(--border);
  font-size: 11px;
}
.chip-info,
.chip-ok {
  font-family: var(--mono);
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  color: var(--ink-2);
  background: var(--field);
}
.chip-ok {
  color: var(--geometry, #86efac);
  border-color: color-mix(in srgb, #86efac 40%, transparent);
  background: color-mix(in srgb, #86efac 10%, transparent);
}
.hint-text {
  margin-left: auto;
  color: var(--ink-3);
}
@media (max-width: 560px) {
  .chart-wrap {
    height: 340px;
  }
  .hint-text {
    display: none;
  }
}
</style>

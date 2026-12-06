<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import ChartLegend, { type LegendItem } from './ChartLegend.vue'
import { state, sampleSet, trace, analysis, scalesResolved, refViews, overflow, probeIndex, probeSampleRead, seekTime } from '../core/store'
import { PALETTE } from '../core/signal'
import {
  Plot,
  prepareCanvas,
  linearMapping,
  drawAxes,
  niceTicks,
  niceStep,
  tickLabel,
  strokeXY,
  drawDots,
  diamond,
  crossMark,
  triangleUp,
  pill,
  warningPill,
  type Rect,
} from '../charts/draw'

const canvasRef = ref<HTMLCanvasElement | null>(null)
const wrapRef = ref<HTMLDivElement | null>(null)
let ro: ResizeObserver | null = null
let stopEffect: (() => void) | null = null
let lastPlot: Plot | null = null
let dragging = false

const legendItems = ref<LegendItem[]>([
  { color: PALETTE.ch1, label: 'CH1 采样折线' },
  { color: PALETTE.ch2, label: 'CH2 采样折线' },
  { color: PALETTE.text, label: '理想正弦' },
  { color: PALETTE.ref, label: '参照虚线', dash: true },
  { color: PALETTE.bad, label: '漏峰', marker: 'cross' },
  { color: PALETTE.warn, label: '低估峰', marker: 'diamond' },
])

function render(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  const prepared = prepareCanvas(canvas)
  if (!prepared) return
  const { ctx, w, h } = prepared

  const ss = sampleSet.value
  const tr = trace.value
  const an = analysis.value
  const rs = scalesResolved.value.timeY
  const refs = refViews.value
  const psr = probeSampleRead.value
  const near = probeIndex.value

  const padL = 56
  const padR = 18
  const padT = 18
  const padB = 36
  const rect: Rect = {
    left: padL,
    top: padT,
    width: Math.max(60, w - padL - padR),
    height: Math.max(60, h - padT - padB),
  }
  const plot = new Plot(ctx, rect, linearMapping(0, ss.duration, rs.min, rs.max))
  lastPlot = plot

  const xStep = niceStep(ss.duration, 8)
  const xTicks = niceTicks(0, ss.duration, 8)
  const yStep = niceStep(rs.max - rs.min, 6)
  const yTicks = niceTicks(rs.min, rs.max, 6)
  drawAxes(plot, {
    xTicks,
    yTicks,
    xStep,
    yStep,
    xFormat: (v) => tickLabel(v, xStep),
    yFormat: (v) => tickLabel(v, yStep),
    xTitle: '时间 t / s',
    yTitle: '电压 u / V',
  })

  plot.clip()

  // 参照（每路用各自通道色的虚线，整体风格与当前曲线区分）
  for (const rv of refs) {
    strokeXY(plot, rv.trace.t, rv.trace.y1, { color: PALETTE.ch1, width: 1.2, dash: [6, 5], alpha: 0.38 })
    strokeXY(plot, rv.trace.t, rv.trace.y2, { color: PALETTE.ch2, width: 1.2, dash: [6, 5], alpha: 0.38 })
  }

  // 理想连续曲线
  if (state.scales.showIdeal) {
    strokeXY(plot, tr.t, tr.y1, { color: PALETTE.ch1, width: 1.1, alpha: 0.5 })
    strokeXY(plot, tr.t, tr.y2, { color: PALETTE.ch2, width: 1.1, alpha: 0.5 })
  }

  // 采样折线
  strokeXY(plot, ss.t, ss.y1, { color: PALETTE.ch1, width: 1.9, alpha: 0.96 })
  strokeXY(plot, ss.t, ss.y2, { color: PALETTE.ch2, width: 1.9, alpha: 0.96 })
  if (ss.count <= 240) {
    drawDots(plot, ss.t, ss.y1, 2.3, PALETTE.ch1, 'rgba(11,18,32,0.9)', 1)
    drawDots(plot, ss.t, ss.y2, 2.3, PALETTE.ch2, 'rgba(11,18,32,0.9)', 1)
  }

  // 峰标记
  if (state.scales.markers) {
    for (const au of an.audits) {
      const color = au.channel === 1 ? PALETTE.ch1 : PALETTE.ch2
      // 只画与理想峰配对上的样点局部峰，避免窗口端点的边缘极值伪标记
      const drawnPeakIdx = new Set<number>()
      for (const row of au.rows) {
        const sp = row.sampledPeak
        if (sp && !drawnPeakIdx.has(sp.index)) {
          drawnPeakIdx.add(sp.index)
          triangleUp(ctx, plot.X(sp.t), plot.Y(sp.value), 4.2, color, color)
        }
      }
      for (const row of au.rows) {
        const px = plot.X(row.idealT)
        const py = plot.Y(row.idealValue)
        diamond(ctx, px, py, 5, color, 'rgba(11,18,32,0.5)', 1.5)
        if (row.status === 'missed') {
          crossMark(ctx, px, py, 7.5, PALETTE.bad, 2.4)
        } else if (row.status === 'weak') {
          diamond(ctx, px, py, 9, PALETTE.warn, undefined, 1.3)
        }
      }
    }
  }

  // 第一对对应峰的 Δt 括号（复查谁先到峰）
  const pair = an.phase.pairs[0]
  if (pair) {
    const x1 = plot.X(pair.row1.idealT)
    const x2 = plot.X(pair.row2.idealT)
    const laneY = rect.top + rect.height - 10
    ctx.save()
    ctx.strokeStyle = 'rgba(219,230,245,0.8)'
    ctx.lineWidth = 1.1
    ctx.beginPath()
    ctx.moveTo(x1, laneY - 5)
    ctx.lineTo(x1, laneY)
    ctx.lineTo(x2, laneY)
    ctx.lineTo(x2, laneY - 5)
    ctx.stroke()
    ctx.restore()
    const dtMs = pair.deltaTIdeal * 1000
    const label = `第1对峰 Δt(t₂−t₁)=${dtMs >= 0 ? '+' : ''}${dtMs.toFixed(0)} ms`
    const cx = Math.max(rect.left + 130, Math.min(rect.left + rect.width - 130, (x1 + x2) / 2))
    pill(ctx, label, cx, laneY - 16, {
      align: 'center',
      color: PALETTE.textStrong,
      border: 'rgba(219,230,245,0.3)',
      font: '11px -apple-system, "PingFang SC", sans-serif',
    })
  }

  // 探针：同步时间线 + 理想点（空心环）+ 样点折线读数点（实心）+ 最近样点环
  const tp = state.probeT
  const px = plot.X(tp)
  ctx.save()
  ctx.strokeStyle = 'rgba(248,250,252,0.65)'
  ctx.lineWidth = 1.2
  ctx.setLineDash([4, 4])
  ctx.beginPath()
  ctx.moveTo(px, rect.top)
  ctx.lineTo(px, rect.top + rect.height)
  ctx.stroke()
  ctx.restore()

  const probePairs: Array<{ yi: number; ys: number; color: string; bright: string }> = [
    { yi: psr.y1Ideal, ys: psr.y1Sample, color: PALETTE.ch1, bright: PALETTE.ch1Bright },
    { yi: psr.y2Ideal, ys: psr.y2Sample, color: PALETTE.ch2, bright: PALETTE.ch2Bright },
  ]
  for (const pp of probePairs) {
    // 理想连续值
    ctx.beginPath()
    ctx.arc(plot.X(tp), plot.Y(pp.yi), 5.2, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(11,18,32,0.9)'
    ctx.fill()
    ctx.strokeStyle = pp.bright
    ctx.lineWidth = 2
    ctx.stroke()
    // 采样折线读数
    ctx.beginPath()
    ctx.arc(plot.X(tp), plot.Y(pp.ys), 3.6, 0, Math.PI * 2)
    ctx.fillStyle = pp.color
    ctx.fill()
    ctx.strokeStyle = '#f8fafc'
    ctx.lineWidth = 1.3
    ctx.stroke()
  }
  // 最近样点顶点环
  for (const yv of [ss.y1[near], ss.y2[near]]) {
    ctx.beginPath()
    ctx.arc(plot.X(ss.t[near]), plot.Y(yv), 7, 0, Math.PI * 2)
    ctx.strokeStyle = 'rgba(248,250,252,0.85)'
    ctx.lineWidth = 1.3
    ctx.stroke()
  }

  plot.unclip()

  const ov = overflow.value
  const ovCount = ov.timeC1 + ov.timeC2
  if (ovCount > 0) warningPill(plot, `纵轴刻度外 ${ovCount} 个样点已裁剪`)
}

function pointerX(e: PointerEvent): number {
  const c = canvasRef.value
  if (!c) return 0
  return e.clientX - c.getBoundingClientRect().left
}

function onPointerDown(e: PointerEvent): void {
  dragging = true
  canvasRef.value?.setPointerCapture(e.pointerId)
  updateFromPointer(e)
}
function onPointerMove(e: PointerEvent): void {
  if (dragging) updateFromPointer(e)
}
function onPointerUp(): void {
  dragging = false
}
function updateFromPointer(e: PointerEvent): void {
  if (!lastPlot) return
  seekTime(lastPlot.invX(pointerX(e)))
}

onMounted(() => {
  render()
  if (wrapRef.value) {
    ro = new ResizeObserver(() => render())
    ro.observe(wrapRef.value)
  }
  // 订阅所有响应式依赖，状态变化即重绘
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
      <h2>① 时间波形 <span class="head-sub">u₁(t) / u₂(t)</span></h2>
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
      <span class="chip-info">窗口 {{ sampleSet.duration.toFixed(2) }} s · {{ sampleSet.count }} 样点 · Δt {{ (sampleSet.dt * 1000).toFixed(1) }} ms</span>
      <span v-if="analysis.phase.applicable" class="chip-ok">
        同频 f={{ analysis.phase.f1.toFixed(2) }} Hz · 覆盖 {{ analysis.coverage.figureCycles.toFixed(2) }} 周期
      </span>
      <span v-else class="chip-warn">相位读数不适用：{{ analysis.phase.blockedReasons.length }} 项条件未满足</span>
      <span class="hint-text">点击/拖动波形区移动探针</span>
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
.head-sub {
  font-size: 11px;
  font-weight: 400;
  color: var(--ink-3);
  font-family: var(--mono);
  margin-left: 6px;
}
.chart-wrap {
  position: relative;
  height: 380px;
  min-height: 280px;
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
.chip-ok,
.chip-warn {
  font-family: var(--mono);
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  color: var(--ink-2);
  background: var(--field);
}
.chip-ok {
  color: var(--good);
  border-color: color-mix(in srgb, var(--good) 40%, transparent);
  background: color-mix(in srgb, var(--good) 10%, transparent);
}
.chip-warn {
  color: var(--warn);
  border-color: color-mix(in srgb, var(--warn) 40%, transparent);
  background: color-mix(in srgb, var(--warn) 10%, transparent);
}
.hint-text {
  margin-left: auto;
  color: var(--ink-3);
}
@media (max-width: 560px) {
  .chart-wrap {
    height: 320px;
  }
  .hint-text {
    display: none;
  }
}
</style>

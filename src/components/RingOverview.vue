<script setup lang="ts">
import { computed } from 'vue'
import { state, ringFrames } from '../core/state'
import type { Gap } from '../core/types'
import { fmt3, fmtMs } from '../core/format'
import TimelineStrip from './TimelineStrip.vue'

const frames = computed(() => {
  state.tick
  state.newestFrameNo
  return ringFrames()
})

const windowStart = computed(() => {
  state.tick
  state.newestFrameNo
  const list = ringFrames()
  return list.length ? list[0]!.t : 0
})
const windowEnd = computed(() => {
  state.tick
  state.newestFrameNo
  const list = ringFrames()
  return list.length ? list[list.length - 1]!.t : state.clock
})

const gaps = computed(() => {
  state.tick
  state.ringCount
  // Re-derive holes from the held frames so UI never trusts cached metadata.
  const list = frames.value
  const out: Gap[] = []
  const fd = 1 / state.fps
  for (let i = 1; i < list.length; i += 1) {
    const a = list[i - 1]!
    const b = list[i]!
    if (b.gapBefore > 0 || b.t > a.t + fd * 2.5 + 1e-9) {
      out.push({
        start: a.t,
        end: b.t,
        duration: b.t - a.t,
        nextFrameNo: b.frameNo,
        prevFrameNo: a.frameNo,
        skippedFrames: b.frameNo - a.frameNo - 1,
      })
    }
  }
  return out
})

const marks = computed(() =>
  state.marks
    .filter((m) => m.at >= windowStart.value)
    .map((m) => ({ at: m.at, color: '#d55181', shape: 'flag' as const, label: `标记 @ ${fmt3(m.at)}s` }))
)

const measuredFps = computed(() => {
  if (!frames.value.length) return null
  const span = windowEnd.value - windowStart.value
  if (span < 0.4) return null
  return (frames.value.length - 1) / span
})

const heldSpan = computed(() => {
  if (!frames.value.length) return []
  return [{ start: windowStart.value, end: Math.max(windowEnd.value, windowStart.value + 1 / state.fps), color: '#184f95' }]
})

const coveragePct = computed(() => {
  if (!frames.value.length) return 0
  const span = windowEnd.value - windowStart.value
  if (span <= 0) return 100
  // Hole widths measured past one nominal frame interval, so jitter stays ~100%.
  const fd = 1 / state.fps
  const hole = gaps.value.reduce((s, g) => s + Math.max(0, g.duration - fd), 0)
  return Math.max(0, Math.min(100, ((span - hole) / span) * 100))
})
</script>

<template>
  <section class="card">
    <div class="card-title">
      <h2>回看窗口（实际内容）</h2>
      <span class="hint">保留 {{ state.retention }}s · 按记录时间让出空间</span>
    </div>

    <div class="metrics">
      <div class="metric">
        <span class="value num">{{ frames.length }}</span>
        <span class="label">窗内帧数</span>
      </div>
      <div class="metric">
        <span class="value num">{{ fmt3(state.ringSpan) }}<span class="unit">s</span></span>
        <span class="label">实际跨度</span>
        <span class="tiny muted">非帧数×间隔</span>
      </div>
      <div class="metric">
        <span class="value num" :class="{ warn: state.ringGapCount > 0 }">{{ fmtMs(state.ringMaxInterval) }}</span>
        <span class="label">最大帧间隔</span>
      </div>
      <div class="metric">
        <span class="value num" :class="{ warn: state.ringGapCount > 0 }">{{ state.ringGapCount }}</span>
        <span class="label">缺帧处</span>
      </div>
      <div class="metric">
        <span class="value num">{{ measuredFps !== null ? measuredFps.toFixed(1) : '—' }}<span class="unit">fps</span></span>
        <span class="label">实测帧率</span>
        <span class="tiny muted">设定 {{ state.fps }} fps</span>
      </div>
      <div class="metric">
        <span class="value num">{{ coveragePct.toFixed(1) }}<span class="unit">%</span></span>
        <span class="label">时间覆盖</span>
      </div>
      <div class="metric">
        <span class="value num muted">{{ fmt3(state.evicted) }}<span class="unit">s</span></span>
        <span class="label">已让出旧内容</span>
      </div>
    </div>

    <div class="strip-wrap">
      <TimelineStrip
        v-if="frames.length"
        :start="windowStart"
        :end="Math.max(windowEnd, windowStart + 1 / state.fps)"
        :ticks="frames.map((f) => f.t)"
        :spans="heldSpan"
        :gaps="gaps"
        :markers="marks"
        :playhead="state.clock <= windowEnd && state.clock >= windowStart ? state.clock : null"
        :height="42"
      />
      <div v-else class="empty-strip">还没有画面</div>
      <div class="axis">
        <span class="num tiny">{{ fmt3(windowStart) }}s</span>
        <span class="num tiny">{{ fmt3(windowEnd) }}s</span>
      </div>
    </div>

    <div class="legend tiny muted">
      <span><i class="key tick" /> 帧</span>
      <span><i class="key hole" /> 缺帧间隔</span>
      <span><i class="key flag" /> 标记点</span>
      <span class="right">保留目标 {{ state.retention }}s · 窗内实有 {{ fmt3(state.ringSpan) }}s</span>
    </div>
  </section>
</template>

<style scoped>
.metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 10px 12px; margin-bottom: 12px; }
.metric { display: flex; flex-direction: column; gap: 2px; }
.metric .value { font-size: 17px; font-weight: 600; letter-spacing: -0.01em; }
.metric .value.warn { color: #f0c46a; }
.metric .unit { font-size: 12px; color: var(--muted); margin-left: 2px; }
.strip-wrap { margin-top: 4px; }
.axis { display: flex; justify-content: space-between; margin-top: 4px; color: var(--muted); }
.legend { display: flex; gap: 14px; align-items: center; margin-top: 8px; flex-wrap: wrap; }
.legend .key { display: inline-block; width: 12px; height: 8px; border-radius: 2px; margin-right: 4px; vertical-align: middle; }
.key.tick { background: rgba(240,239,236,0.5); width: 3px; height: 10px; }
.key.hole { background: repeating-linear-gradient(135deg, rgba(208,59,59,0.6) 0 2px, rgba(208,59,59,0.2) 2px 4px); }
.key.flag { background: #d55181; width: 6px; height: 10px; }
.empty-strip { height: 42px; display: grid; place-items: center; border: 1px dashed var(--hair-strong); border-radius: 6px; color: var(--muted); font-size: 12px; }
.right { margin-left: auto; }
</style>

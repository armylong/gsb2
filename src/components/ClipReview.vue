<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import TimelineStrip from './TimelineStrip.vue'
import { useReview } from '../composables/useReview'
import type { Clip } from '../core/types'
import { renderToCanvas } from '../core/scene'
import { CLIP_COLORS, coverageOfClip } from '../core/clipStore'
import { clipTrack } from '../core/tracks'
import { state } from '../core/state'
import { fmt3, fmtMs } from '../core/format'

const props = defineProps<{ clip: Clip }>()

const canvas = ref<HTMLCanvasElement | null>(null)
const color = computed(() => CLIP_COLORS[props.clip.colorIndex % CLIP_COLORS.length]!)

const trackVersion = computed(() => {
  state.tick
  return `${props.clip.frames.length}|${props.clip.status}|${props.clip.requestedEnd}`
})
const track = shallowRef(clipTrack(props.clip, `C${props.clip.colorIndex + 1}`))
watch(trackVersion, () => {
  track.value = clipTrack(props.clip, `C${props.clip.colorIndex + 1}`)
})

const cov = computed(() => {
  void state.tick
  return coverageOfClip(props.clip)
})

const review = useReview(() => track.value)
const { position, playing, speed, duration, currentFrame, inGap, relativeTime, absoluteTime } = review

const spans = computed(() => {
  const t = track.value
  const c = cov.value
  const out: { start: number; end: number; color: string; label?: string; dashed?: boolean; faded?: boolean }[] = []
  if (c.firstT !== null && c.lastT !== null) {
    out.push({
      start: Math.max(t.origin, c.firstT),
      end: Math.min(t.end, c.lastT + t.frameDuration),
      color: color.value,
      label: `${c.frameCount} 帧`,
    })
  }
  if (c.headMissing > 0.0005) {
    out.push({ start: t.origin, end: Math.max(t.origin, c.firstT ?? props.clip.markAt), color: '#d03b3b', dashed: true, faded: true })
  }
  if (c.tailMissing > 0.0005) {
    out.push({
      start: Math.min(t.end, (c.lastT ?? t.origin) + t.frameDuration),
      end: t.end,
      color: '#ec835a',
      dashed: true,
      faded: true,
    })
  }
  return out
})

// Only holes between two real frames belong in the strip's hole layer; head and
// tail shortfall already have their own dashed spans and their own readouts.
const internalGaps = computed(() => cov.value.gaps.filter((g) => g.prevFrameNo !== null && g.nextFrameNo !== null))
const markers = computed(() => [{ at: props.clip.markAt, color: '#f0efec', shape: 'flag' as const, label: `标记 @ ${fmt3(props.clip.markAt)}s` }])
const playhead = computed(() => track.value.origin + position.value)
const markOffset = computed(() => props.clip.markAt - track.value.origin)
const markPct = computed(() => (markOffset.value / Math.max(0.001, track.value.end - track.value.origin)) * 100)

function draw(): void {
  const el = canvas.value
  if (!el) return
  const f = currentFrame.value
  if (f) renderToCanvas(el, f.frameNo, f.t)
  else renderToCanvas(el, 0, 0)
}

watch(() => [canvas.value, currentFrame.value?.frameNo], draw, { flush: 'post' })
onMounted(draw)

function onScrub(e: Event): void {
  review.seek(Number((e.target as HTMLInputElement).value))
}
</script>

<template>
  <div class="review">
    <div class="rv-body">
      <div class="canvas-wrap">
        <canvas ref="canvas" class="review-canvas" />
        <div v-if="inGap" class="gap-banner">缺帧处 · 读到最近的前一帧 F{{ currentFrame?.frameNo }}（原始 {{ fmt3(currentFrame?.t ?? 0) }}s）</div>
      </div>

      <div class="readouts">
        <div class="ro-row"><span class="ro-k">帧号</span><span class="ro-v num">{{ currentFrame?.frameNo ?? '—' }}</span></div>
        <div class="ro-row"><span class="ro-k">帧原始时间</span><span class="ro-v num">{{ currentFrame ? fmt3(currentFrame.t) + 's' : '—' }}</span></div>
        <div class="ro-row"><span class="ro-k">片段内时间</span><span class="ro-v num">{{ currentFrame ? fmt3(currentFrame.offset) + 's' : '—' }}</span></div>
        <div class="ro-row"><span class="ro-k">离标记</span><span class="ro-v num">{{ currentFrame ? ((currentFrame.t - clip.markAt) >= 0 ? '+' : '') + fmt3(currentFrame.t - clip.markAt) + 's' : '—' }}</span></div>
        <div class="ro-row"><span class="ro-k">游标原始时间</span><span class="ro-v num">{{ fmt3(absoluteTime) }}<small>s</small></span></div>
        <div class="ro-row"><span class="ro-k">帧数 / 内部缺口</span><span class="ro-v num">{{ cov.frameCount }}<small> / {{ internalGaps.length }}</small></span></div>
      </div>
    </div>

    <div class="transport">
      <div class="row">
        <button class="sm" @click="review.stepFrame(-1)" title="上一帧">◀ 帧</button>
        <button class="sm primary" @click="review.toggle">{{ playing ? '暂停' : '播放' }}</button>
        <button class="sm" @click="review.stepFrame(1)" title="下一帧">帧 ▶</button>
        <span class="tiny muted">速度</span>
        <select class="sm-select" :value="speed" @change="speed = Number(($event.target as HTMLSelectElement).value)">
          <option :value="0.25">¼×</option>
          <option :value="0.5">½×</option>
          <option :value="1">1×</option>
          <option :value="2">2×</option>
        </select>
        <span class="tiny num muted pos">{{ fmt3(relativeTime) }} / {{ fmt3(duration) }}s</span>
      </div>
      <input class="scrub" type="range" min="0" :max="Math.max(0.001, duration)" step="0.001" :value="position" @input="onScrub" />
    </div>

    <div class="rv-strip">
      <TimelineStrip
        :start="track.origin"
        :end="Math.max(track.end, track.origin + 0.001)"
        :spans="spans"
        :gaps="internalGaps"
        :markers="markers"
        :playhead="playhead"
        :height="26"
      />
      <div class="rv-axis tiny num muted">
        <span>{{ fmt3(track.origin) }}s</span>
        <span class="mid" :style="{ left: Math.min(98, Math.max(2, markPct)) + '%' }">▲ 标记</span>
        <span>{{ fmt3(track.end) }}s</span>
      </div>
      <div class="req-note tiny muted">
        <span v-if="cov.headMissing > 0.0005">开头不足 {{ fmtMs(cov.headMissing) }}</span>
        <span v-if="cov.tailMissing > 0.0005">结尾不足 {{ fmtMs(cov.tailMissing) }}</span>
        <span v-if="cov.internalGapTotal > 0.0005">窗内间隔 {{ fmtMs(cov.internalGapTotal) }}</span>
        <span v-if="cov.headMissing <= 0.0005 && cov.tailMissing <= 0.0005 && cov.internalGapTotal <= 0.0005">全部覆盖</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.review { display: flex; flex-direction: column; gap: 9px; }
.rv-body { display: flex; flex-direction: column; gap: 8px; }
.canvas-wrap { position: relative; }
.review-canvas { width: 100%; aspect-ratio: 16 / 9; max-height: 300px; display: block; border-radius: 7px; border: 1px solid var(--hair); background: #0b0c0f; }
.readouts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px 8px; }
@media (max-width: 1200px) { .readouts { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.ro-row { display: flex; justify-content: space-between; gap: 6px; background: rgba(255,255,255,0.03); border: 1px solid var(--hair); border-radius: 6px; padding: 3px 8px; }
.ro-k { font-size: 11px; color: var(--muted); }
.ro-v { font-size: 12px; }
.ro-v small { font-size: 10px; color: var(--muted); margin-left: 1px; }
.gap-banner { position: absolute; left: 8px; bottom: 8px; background: rgba(208,59,59,0.85); color: #fff; font-size: 11px; padding: 3px 8px; border-radius: 5px; }
.transport { display: flex; flex-direction: column; gap: 7px; }
.scrub { width: 100%; }
.pos { margin-left: auto; }
.sm-select { background: #111112; border: 1px solid var(--hair-strong); border-radius: 6px; padding: 2px 4px; font-size: 12px; }
.rv-strip { display: flex; flex-direction: column; gap: 3px; }
.rv-axis { display: flex; justify-content: space-between; position: relative; height: 14px; }
.rv-axis .mid { position: absolute; transform: translateX(-50%); color: var(--ink-2); }
.req-note { display: flex; gap: 10px; flex-wrap: wrap; }
</style>

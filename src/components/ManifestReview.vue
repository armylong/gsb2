<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import TimelineStrip from './TimelineStrip.vue'
import { useReview } from '../composables/useReview'
import type { PlaybackTrack } from '../core/types'
import { parseManifest, manifestToTrack, type Manifest } from '../core/tracks'
import { renderToCanvas } from '../core/scene'
import { exportFrameListText, clips, colorName, downloadText } from '../core/state'
import { fmt3, fmtMs } from '../core/format'

const text = ref('')
const error = ref<string | null>(null)
const warnings = ref<string[]>([])
const canvas = ref<HTMLCanvasElement | null>(null)
const track = ref<PlaybackTrack | null>(null)
const manifest = ref<Manifest | null>(null)
const sourceName = ref('')

const review = useReview(() => track.value)
const { position, playing, speed, duration, currentFrame, inGap, relativeTime } = review

const spans = computed(() => {
  const t = track.value
  if (!t || !t.frames.length) return []
  const first = t.frames[0]!
  const last = t.frames[t.frames.length - 1]!
  const out: { start: number; end: number; color: string; label?: string; dashed?: boolean }[] = [
    { start: Math.max(t.origin, first.t), end: Math.min(t.end, last.t + t.frameDuration), color: '#9085e9', label: `${t.frames.length} 帧` },
  ]
  if (t.headMissing > 0.0005) out.push({ start: t.origin, end: first.t, color: '#d03b3b', dashed: true })
  if (t.tailMissing > 0.0005) out.push({ start: Math.min(t.end, last.t + t.frameDuration), end: t.end, color: '#ec835a', dashed: true })
  return out
})

const markers = computed(() => {
  const t = track.value
  return t && t.markAt !== null ? [{ at: t.markAt, color: '#f0efec', shape: 'flag' as const, label: '标记位置' }] : []
})

const playhead = computed(() => (track.value ? track.value.origin + position.value : null))

const internalGaps = computed(() => (track.value?.gaps ?? []).filter((g) => g.prevFrameNo !== null && g.nextFrameNo !== null && g.duration > 0.0005))
const gapCount = computed(() => internalGaps.value.length)

function drawCurrent(): void {
  const el = canvas.value
  if (!el) return
  if (currentFrame.value) renderToCanvas(el, currentFrame.value.frameNo, currentFrame.value.t)
  else renderToCanvas(el, 0, 0)
}

watch(() => [canvas.value, currentFrame.value?.frameNo, track.value?.origin], drawCurrent, { flush: 'post' })
onMounted(drawCurrent)

function loadText(): void {
  const res = parseManifest(text.value)
  if (!res.ok) {
    error.value = res.error
    warnings.value = []
    track.value = null
    manifest.value = null
    return
  }
  error.value = null
  warnings.value = res.warnings
  manifest.value = res.manifest
  track.value = manifestToTrack(res.manifest, sourceName.value || '导入清单')
  if (!sourceName.value) sourceName.value = '导入清单'
  position.value = 0
  review.seek(0)
  requestAnimationFrame(drawCurrent)
}

function fileLoaded(e: Event): void {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const reader = new FileReader()
  reader.onload = () => {
    text.value = String(reader.result ?? '')
    sourceName.value = file.name
    loadText()
  }
  reader.onerror = () => {
    error.value = '文件读取失败'
  }
  reader.readAsText(file)
  input.value = ''
}

function loadSample(): void {
  const clip = clips.list()[0]
  if (!clip) {
    error.value = '先生成至少一个片段，才能取示例清单'
    return
  }
  text.value = exportFrameListText(clip)
  sourceName.value = `${colorName(clip.colorIndex)} 的片段帧清单`
  loadText()
}

function downloadJson(): void {
  if (!manifest.value) return
  downloadText(`manifest-${manifest.value.clipId}.json`, JSON.stringify(manifest.value, null, 2), 'application/json')
}

function clear(): void {
  track.value = null
  manifest.value = null
  text.value = ''
  error.value = null
  warnings.value = []
  sourceName.value = ''
  review.seek(0)
}
</script>

<template>
  <section class="card">
    <div class="card-title">
      <h2>独立回看区 · 帧清单</h2>
      <span class="hint">打开清单复现顺序与间隔</span>
    </div>

    <div class="io">
      <div class="row">
        <button class="sm primary" @click="loadText" :disabled="!text.trim()">解析并回放</button>
        <label class="sm file-btn">
          打开 JSON
          <input type="file" accept="application/json,.json,text/plain,.txt,.tsv" @change="fileLoaded" />
        </label>
        <button class="sm" @click="loadSample">取最近片段清单</button>
        <button class="sm" @click="downloadJson" :disabled="!manifest">下载 JSON</button>
        <button class="sm ghost" @click="clear" :disabled="!track && !text">清空</button>
      </div>
      <textarea v-model="text" class="manifest-text" rows="4" spellcheck="false" placeholder="粘贴导出的帧清单（TSV 文本）或 JSON，也可点击「取最近片段清单」"></textarea>
      <div v-if="error" class="msg err">解析失败：{{ error }}</div>
      <div v-for="(w, i) in warnings" :key="i" class="msg warn">{{ w }}</div>
    </div>

    <div v-if="track" class="playback">
      <div class="pb-head">
        <strong>{{ track.title }}</strong>
        <span class="tiny muted">{{ sourceName }} · 起点 {{ fmt3(track.origin) }}s · 终点 {{ fmt3(track.end) }}s</span>
      </div>

      <div class="pb-body">
        <div class="canvas-wrap">
          <canvas ref="canvas" class="review-canvas" />
          <div v-if="inGap" class="gap-banner">缺帧处 · 读到最近的前一帧 F{{ currentFrame?.frameNo }}</div>
        </div>
        <div class="readouts">
          <div class="ro-row"><span class="ro-k">原始时间</span><span class="ro-v num">{{ fmt3(currentFrame?.t ?? 0) }}<small>s</small></span></div>
          <div class="ro-row"><span class="ro-k">清单内时间</span><span class="ro-v num">{{ fmt3(currentFrame?.offset ?? 0) }}<small>s</small></span></div>
          <div class="ro-row"><span class="ro-k">帧号</span><span class="ro-v num">{{ currentFrame?.frameNo ?? '—' }}</span></div>
          <div class="ro-row"><span class="ro-k">标记位置</span><span class="ro-v num">{{ track.markAt !== null ? fmt3(track.markAt) + 's' : '无' }}</span></div>
          <div class="ro-row ro-muted"><span class="ro-k">清单帧数</span><span class="ro-v num">{{ track.frames.length }}</span></div>
          <div class="ro-row ro-muted"><span class="ro-k">间隔处</span><span class="ro-v num">{{ gapCount }}</span></div>
        </div>
      </div>

      <div class="transport">
        <div class="row">
          <button class="sm" @click="review.stepFrame(-1)">◀ 帧</button>
          <button class="sm primary" @click="review.toggle">{{ playing ? '暂停' : '播放' }}</button>
          <button class="sm" @click="review.stepFrame(1)">帧 ▶</button>
          <span class="tiny muted">速度</span>
          <select class="sm-select" :value="speed" @change="speed = Number(($event.target as HTMLSelectElement).value)">
            <option :value="0.25">¼×</option>
            <option :value="0.5">½×</option>
            <option :value="1">1×</option>
            <option :value="2">2×</option>
          </select>
          <span class="tiny num muted pos">{{ fmt3(relativeTime) }} / {{ fmt3(duration) }}s</span>
        </div>
        <input class="scrub" type="range" min="0" :max="Math.max(0.001, duration)" step="0.001" :value="position"
          @input="review.seek(Number(($event.target as HTMLInputElement).value))" />
      </div>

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
        <span>{{ fmt3(track.end) }}s</span>
      </div>
      <div class="req-note tiny muted">
        <span v-if="track.headMissing > 0.0005">开头不足 {{ fmtMs(track.headMissing) }}</span>
        <span v-if="track.tailMissing > 0.0005">结尾不足 {{ fmtMs(track.tailMissing) }}</span>
        <span v-if="gapCount">清单中 {{ gapCount }} 处间隔照原顺序保留</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.io { display: flex; flex-direction: column; gap: 8px; }
.file-btn { position: relative; overflow: hidden; display: inline-flex; align-items: center; background: var(--surface-3); border: 1px solid var(--hair-strong); border-radius: 6px; padding: 4px 9px; font-size: 12px; cursor: pointer; }
.file-btn:hover { background: #31312f; }
.file-btn input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.manifest-text { width: 100%; font-family: var(--mono); font-size: 12px; line-height: 1.5; resize: vertical; }
.msg { font-size: 12px; padding: 5px 9px; border-radius: 6px; }
.msg.err { color: #f3b5b5; background: rgba(208,59,59,0.14); border: 1px solid rgba(208,59,59,0.4); }
.msg.warn { color: #f0d49a; background: rgba(250,178,25,0.10); border: 1px solid rgba(250,178,25,0.32); }
.playback { margin-top: 12px; display: flex; flex-direction: column; gap: 9px; }
.pb-head { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.pb-body { display: flex; flex-direction: column; gap: 8px; }
.canvas-wrap { position: relative; }
.review-canvas { width: 100%; aspect-ratio: 16 / 9; max-height: 300px; display: block; border-radius: 7px; border: 1px solid var(--hair); background: #0b0c0f; }
.readouts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 8px; }
.ro-row { display: flex; justify-content: space-between; gap: 8px; background: rgba(255,255,255,0.03); border: 1px solid var(--hair); border-radius: 6px; padding: 3px 8px; }
.ro-k { font-size: 11px; color: var(--muted); }
.ro-v { font-size: 12px; }
.ro-v small { font-size: 10px; color: var(--muted); }
.ro-muted { opacity: 0.7; }
.gap-banner { position: absolute; left: 8px; bottom: 8px; background: rgba(208,59,59,0.85); color: #fff; font-size: 11px; padding: 3px 8px; border-radius: 5px; }
.transport { display: flex; flex-direction: column; gap: 7px; }
.scrub { width: 100%; }
.pos { margin-left: auto; }
.sm-select { background: #111112; border: 1px solid var(--hair-strong); border-radius: 6px; padding: 2px 4px; font-size: 12px; }
.rv-axis { display: flex; justify-content: space-between; }
.req-note { display: flex; gap: 10px; flex-wrap: wrap; }
</style>

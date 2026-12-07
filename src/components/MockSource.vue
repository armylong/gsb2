<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { renderToCanvas } from '../core/scene'
import {
  state,
  startSource,
  pauseSource,
  stopSource,
  setFps,
  setJitter,
  setRetention,
  setBefore,
  setAfter,
  dropFrames,
  markNow,
  ringFrames,
} from '../core/state'
import { fmt3, fmtClock } from '../core/format'

const canvas = ref<HTMLCanvasElement | null>(null)
const fpsOptions = [12, 18, 24, 30]

const retentionOptions = [4, 6, 8, 12, 20, 30]

const jitterLabel = computed(() => (state.jitter === 0 ? '无抖动' : `±${(state.jitter * 100).toFixed(0)}%`))

watch(
  () => [state.tick, state.newestFrameNo, state.fps],
  () => {
    const el = canvas.value
    if (!el) return
    const newest = ringFrames()[ringFrames().length - 1]
    if (newest) renderToCanvas(el, newest.frameNo, newest.t)
    else renderToCanvas(el, 0, 0)
  },
)

onMounted(() => {
  const el = canvas.value
  if (el) {
    const frames = ringFrames()
    const newest = frames[frames.length - 1]
    if (newest) renderToCanvas(el, newest.frameNo, newest.t)
  }
  if (!state.running && !state.sourceStopped) startSource()
})

function toggleRun(): void {
  if (state.sourceStopped) {
    startSource()
    return
  }
  pauseSource()
}

const dropBusy = computed(() => !state.running || state.paused)
</script>

<template>
  <section class="card mock">
    <div class="card-title">
      <h2>模拟画面源</h2>
      <span class="chip" :class="{ live: state.running && !state.paused }">
        <span class="dot" :style="{ background: state.sourceStopped ? '#d03b3b' : state.paused ? '#fab219' : '#0ca30c' }" />
        {{ state.sourceStopped ? '已停止' : state.paused ? '已暂停' : '记录中' }}
      </span>
    </div>

    <div class="stage">
      <canvas ref="canvas" class="live-canvas" />
      <div class="stage-meta">
        <div class="meta-main">
          <span class="num big">{{ fmtClock(state.clock) }}</span>
          <span class="tiny muted">记录时间</span>
        </div>
        <div class="meta-sub">
          <span class="num">F {{ state.newestFrameNo || '—' }}</span>
          <span class="tiny muted">最近帧</span>
        </div>
      </div>
    </div>

    <div class="controls">
      <div class="row">
        <button class="primary" @click="toggleRun" :disabled="state.sourceStopped && false">
          {{ state.sourceStopped ? '重新开始' : state.paused ? '继续' : '暂停' }}
        </button>
        <button @click="startSource" :disabled="!state.paused && state.running">重新开始</button>
        <button class="danger" @click="stopSource" :disabled="state.sourceStopped">停止源</button>
        <span class="divider-v" />
        <button class="primary mark" @click="markNow" :disabled="state.sourceStopped">
          打标记 <span class="tiny">(M)</span>
        </button>
        <span class="muted tiny">按键 M 或此处打点</span>
      </div>

      <div class="field-grid">
        <label class="field">
          <span class="label">供帧速率</span>
          <select :value="state.fps" @change="setFps(Number(($event.target as HTMLSelectElement).value))">
            <option v-for="f in fpsOptions" :key="f" :value="f">{{ f }} fps</option>
          </select>
        </label>
        <label class="field">
          <span class="label">时间抖动 {{ jitterLabel }}</span>
          <input type="range" min="0" max="0.35" step="0.01" :value="state.jitter"
            @input="setJitter(Number(($event.target as HTMLInputElement).value))" />
        </label>
        <label class="field">
          <span class="label">制造间隔</span>
          <div class="row">
            <button class="sm" :disabled="dropBusy" @click="dropFrames(1)">丢 1 帧</button>
            <button class="sm" :disabled="dropBusy" @click="dropFrames(3)">丢 3 帧</button>
            <button class="sm" :disabled="dropBusy" @click="dropFrames(8)">丢 8 帧</button>
            <span class="tiny muted">{{ dropBusy ? '需运行中' : '下一批' }}</span>
          </div>
        </label>
      </div>

      <div class="divider" />

      <div class="field-grid">
        <label class="field">
          <span class="label">回看窗口保留时长</span>
          <div class="row">
            <select :value="state.retention" @change="setRetention(Number(($event.target as HTMLSelectElement).value))">
              <option v-for="s in retentionOptions" :key="s" :value="s">{{ s }} 秒</option>
            </select>
            <span class="tiny muted">按记录时间裁掉旧帧</span>
          </div>
        </label>
        <label class="field">
          <span class="label">标记前回看 {{ fmt3(state.before) }}s</span>
          <input type="range" min="0" max="8" step="0.5" :value="state.before"
            @input="setBefore(Number(($event.target as HTMLInputElement).value))" />
        </label>
        <label class="field">
          <span class="label">标记后继续 {{ fmt3(state.after) }}s</span>
          <input type="range" min="0" max="8" step="0.5" :value="state.after"
            @input="setAfter(Number(($event.target as HTMLInputElement).value))" />
        </label>
      </div>
    </div>
  </section>
</template>

<style scoped>
.stage { position: relative; border-radius: 8px; overflow: hidden; border: 1px solid var(--hair); background: #0b0c0f; }
.live-canvas { width: 100%; aspect-ratio: 16 / 9; display: block; }
.stage-meta {
  position: absolute; left: 10px; right: 10px; bottom: 8px;
  display: flex; justify-content: space-between; align-items: flex-end;
  pointer-events: none;
}
.meta-main { display: flex; align-items: baseline; gap: 7px; background: rgba(10,10,12,0.72); padding: 3px 8px; border-radius: 6px; }
.meta-sub { display: flex; align-items: baseline; gap: 6px; background: rgba(10,10,12,0.72); padding: 3px 8px; border-radius: 6px; }
.big { font-size: 20px; font-weight: 600; letter-spacing: 0.01em; }
.controls { margin-top: 12px; display: flex; flex-direction: column; gap: 12px; }
.field-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px 16px; }
.field { display: flex; flex-direction: column; gap: 6px; }
.field select { width: 100%; }
.divider-v { width: 1px; height: 22px; background: var(--hair); margin: 0 4px; }
.mark { font-weight: 600; letter-spacing: 0.03em; }
.chip.live { border-color: rgba(12,163,12,0.35); }
</style>

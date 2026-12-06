<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import {
  focusMeasure,
  setActivePos,
  state,
  stepNext,
  stepPrev,
  toggleAutoplay,
} from '../core/store'
import { frameLabel } from '../core/format'
import type { Step } from '../core/types'

const steps = computed<Step[]>(() => state.expansion?.steps ?? [])
const current = computed<Step | null>(
  () => steps.value[state.activePos - 1] ?? null,
)
const next = computed<Step | null>(() => steps.value[state.activePos] ?? null)
const total = computed(() => steps.value.length)
const progress = computed(() =>
  total.value > 1 ? Math.round(((state.activePos - 1) / (total.value - 1)) * 100) : 100,
)

const currentOccurrences = computed<number[]>(() =>
  current.value
    ? (state.expansion?.positionsByMeasure[current.value.measureId] ?? [])
    : [],
)

const nextReason = computed<string>(() => {
  const n = next.value
  if (!n) return '已是展开顺序的最后一个位置，演奏核对结束。'
  if (n.entry.kind === 'linear') {
    return `顺读到下一小节（第 ${n.label} 小节），不触发任何记号。`
  }
  return n.entry.text
})

function goFirst(): void {
  setActivePos(1)
}
function goLast(): void {
  setActivePos(total.value)
}

function locateInScore(): void {
  if (current.value) focusMeasure(current.value.measureId)
}

// —— 自动走步 ——
let timer: number | undefined
watch(
  () => state.autoplay,
  (on) => {
    window.clearInterval(timer)
    if (on) {
      timer = window.setInterval(() => {
        if (state.activePos >= total.value) {
          state.autoplay = false
          return
        }
        stepNext()
      }, 950)
    }
  },
)
onBeforeUnmount(() => window.clearInterval(timer))

// —— 键盘左右键走步 ——
function onKeydown(e: KeyboardEvent): void {
  if (state.printOpen) return
  const target = e.target as HTMLElement | null
  const tag = target?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
    e.preventDefault()
    stepNext()
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
    e.preventDefault()
    stepPrev()
  } else if (e.key === 'Home') {
    e.preventDefault()
    goFirst()
  } else if (e.key === 'End') {
    e.preventDefault()
    goLast()
  }
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <aside id="stepper-panel" class="panel stepper-panel" aria-labelledby="stepper-title">
    <header class="stepper-head">
      <h2 id="stepper-title"><span class="section-no">3</span>逐步核对</h2>
      <span class="pos-readout" v-if="current">{{ state.activePos }} / {{ total }}</span>
    </header>

    <div class="progress-track" aria-hidden="true">
      <div class="progress-fill" :style="{ width: `${progress}%` }"></div>
    </div>

    <div v-if="current" class="step-stage">
      <div class="stage-label">当前位置对应的原谱小节</div>
      <div class="current-card" :class="`entry-${current.entry.kind}`">
        <div class="current-number">{{ current.label }}</div>
        <div class="current-pos">展开位置 #{{ current.pos }}</div>
      </div>

      <div class="frames-box">
        <div class="frames-title">当前反复状态</div>
        <div v-if="current.frames.length" class="frame-list">
          <span
            v-for="(f, i) in current.frames"
            :key="`${f.markId}-${i}`"
            class="frame-chip"
            :class="f.kind === 'volta' ? 'frame-volta' : 'frame-repeat'"
          >
            {{ frameLabel(f) }}
          </span>
        </div>
        <div v-else class="frame-empty">不在任何反复记号内 —— 这一小节顺读，只出现一次。</div>
      </div>

      <div class="reason-box arrival" :class="`reason-${current.entry.kind}`">
        <div class="reason-tag">到达本步</div>
        <p>{{ current.entry.text }}</p>
      </div>

      <div class="reason-box next">
        <div class="reason-tag">下一步</div>
        <p>{{ nextReason }}</p>
      </div>

      <div class="occ-nav">
        <span class="occ-nav-label">第 {{ current.label }} 小节的全部位置：</span>
        <div class="occ-nav-chips">
          <button
            v-for="p in currentOccurrences"
            :key="p"
            type="button"
            class="mini-pos"
            :class="{ 'is-active': p === state.activePos }"
            @click="setActivePos(p)"
          >
            #{{ p }}
          </button>
        </div>
      </div>

      <button type="button" class="btn btn-ghost locate-btn" @click="locateInScore">
        ⌖ 在原谱条中定位第 {{ current.label }} 小节
      </button>
    </div>

    <div v-else class="step-empty">暂无有效展开，请先修正记号配置。</div>

    <div class="transport" role="group" aria-label="走步控制">
      <button type="button" class="ctrl-btn" title="回到第一个位置 (Home)" :disabled="!current || state.activePos === 1" @click="goFirst">
        ⏮
      </button>
      <button type="button" class="ctrl-btn ctrl-main" title="上一小节 (←)" :disabled="!current || state.activePos === 1" @click="stepPrev">
        ◀ 上一节
      </button>
      <button
        type="button"
        class="ctrl-btn ctrl-play"
        :class="{ 'is-playing': state.autoplay }"
        :title="state.autoplay ? '暂停自动走步' : '自动走步（每 0.95 秒一节）'"
        :disabled="!current"
        @click="toggleAutoplay"
      >
        {{ state.autoplay ? '⏸ 暂停' : '▶ 自动' }}
      </button>
      <button type="button" class="ctrl-btn ctrl-main" title="下一小节 (→)" :disabled="!current || state.activePos === total" @click="stepNext">
        下一节 ▶
      </button>
      <button type="button" class="ctrl-btn" title="跳到最后位置 (End)" :disabled="!current || state.activePos === total" @click="goLast">
        ⏭
      </button>
    </div>
    <p class="kbd-hint">键盘 ← → 逐节走步，Home / End 跳首尾。从展开条中间点入时，会按那次出现的遍/圈状态继续。</p>
  </aside>
</template>

<style scoped>
.stepper-panel {
  padding: 18px 18px 16px;
  position: sticky;
  top: 14px;
}
.stepper-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.stepper-head h2 {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 17px;
  margin: 0;
}
.section-no {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff8f0;
  font-size: 14px;
  font-weight: 800;
}
.pos-readout {
  font-variant-numeric: tabular-nums;
  font-weight: 800;
  font-size: 15px;
  color: var(--accent);
  background: #fdeee8;
  border-radius: 999px;
  padding: 3px 12px;
}
.progress-track {
  height: 6px;
  border-radius: 999px;
  background: #ece2cb;
  overflow: hidden;
  margin-bottom: 14px;
}
.progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #d97757, var(--accent));
  transition: width 0.2s ease;
}

.step-stage {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.stage-label {
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--muted);
}
.current-card {
  align-self: center;
  width: 132px;
  padding: 14px 10px 12px;
  border-radius: 16px;
  text-align: center;
  border: 2px solid #d9cdb2;
  background: linear-gradient(180deg, #fffdf8, #f8f1e0);
  box-shadow: 0 6px 18px rgba(74, 58, 32, 0.12);
}
.current-card.entry-repeat-jump,
.current-card.entry-volta-jump {
  border-color: #b45309;
  background: linear-gradient(180deg, #fffaf0, #fbeed3);
}
.current-card.entry-volta-skip {
  border-color: #be123c;
  background: linear-gradient(180deg, #fff5f7, #fbe3e9);
}
.current-number {
  font-family: var(--font-serif);
  font-size: 52px;
  font-weight: 800;
  line-height: 1;
  color: #2f281c;
}
.current-card.entry-repeat-jump .current-number,
.current-card.entry-volta-jump .current-number { color: #92400e; }
.current-card.entry-volta-skip .current-number { color: #9f1239; }
.current-pos {
  margin-top: 6px;
  font-size: 12px;
  font-weight: 700;
  color: var(--muted);
}

.frames-box {
  background: #f4efe2;
  border: 1px solid #e4d9c0;
  border-radius: 12px;
  padding: 10px 12px;
}
.frames-title {
  font-size: 11.5px;
  font-weight: 800;
  color: #6f6249;
  margin-bottom: 7px;
  letter-spacing: 0.04em;
}
.frame-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.frame-chip {
  font-size: 12px;
  font-weight: 700;
  border-radius: 999px;
  padding: 3px 10px;
  border: 1px solid;
}
.frame-volta {
  color: #1d4ed8;
  background: #eaf0fe;
  border-color: #b9ccf7;
}
.frame-repeat {
  color: #0f766e;
  background: #e6f4f2;
  border-color: #9fd4cd;
}
.frame-empty {
  font-size: 12.5px;
  color: var(--muted);
  line-height: 1.5;
}

.reason-box {
  border-radius: 12px;
  padding: 10px 12px;
  border: 1px solid #e4d9c0;
  background: #fffdf8;
}
.reason-tag {
  display: inline-block;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.06em;
  color: #fff;
  background: #8a8175;
  border-radius: 6px;
  padding: 2px 8px;
  margin-bottom: 6px;
}
.reason-box p {
  margin: 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--ink-soft);
}
.reason-box.arrival.reason-repeat-jump .reason-tag,
.reason-box.arrival.reason-volta-jump .reason-tag { background: #b45309; }
.reason-box.arrival.reason-volta-skip .reason-tag { background: #be123c; }
.reason-box.arrival.reason-linear .reason-tag { background: #9a8a68; }
.reason-box.next .reason-tag { background: var(--accent); }

.occ-nav {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.occ-nav-label {
  font-size: 12px;
  color: var(--muted);
}
.occ-nav-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.mini-pos {
  border: 1.5px solid #d8c9a8;
  background: #fffdf8;
  border-radius: 8px;
  padding: 3px 10px;
  font-size: 12px;
  font-weight: 700;
  color: var(--ink-soft);
  cursor: pointer;
  font-variant-numeric: tabular-nums;
}
.mini-pos:hover { border-color: var(--accent); color: var(--accent); }
.mini-pos.is-active {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.locate-btn {
  width: 100%;
}

.transport {
  margin-top: 14px;
  display: flex;
  gap: 6px;
  align-items: stretch;
}
.ctrl-btn {
  flex: 1;
  min-width: 0;
  border: 1.5px solid #d8c9a8;
  background: #fffdf8;
  color: var(--ink);
  border-radius: 10px;
  padding: 9px 6px;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.12s ease;
  white-space: nowrap;
}
.ctrl-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
  transform: translateY(-1px);
}
.ctrl-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.ctrl-btn.ctrl-main {
  flex: 1.3;
}
.ctrl-play.is-playing {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.kbd-hint {
  margin: 10px 2px 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--muted);
}
.step-empty {
  padding: 30px 10px;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
}

@media (max-width: 1080px) {
  .stepper-panel {
    position: static;
  }
}
</style>

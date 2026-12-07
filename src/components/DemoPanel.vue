<script setup lang="ts">
import { computed } from 'vue'
import { lab, actions } from '../store/lab'

const frameCount = computed(() => lab.frames.length)
const spillIndex = computed(() => actions.firstSpillIndex())
const spillFrame = computed(() => (spillIndex.value >= 0 ? lab.frames[spillIndex.value] : null))

function onSeek(e: Event): void {
  actions.demoSeek(Number((e.target as HTMLInputElement).value))
}
</script>

<template>
  <section class="card" aria-label="逐步倾斜演示">
    <div class="card-head">
      <h2 class="card-title"><span class="idx">3</span>可暂停的逐步倾斜演示</h2>
      <span class="card-hint">从竖直开始，每步固定角度</span>
    </div>

    <div class="demo-controls">
      <div class="seg" role="group" aria-label="转动方向">
        <button :class="{ active: lab.dir === 1 }" @click="actions.setDir(1)">↻ 向右倾</button>
        <button :class="{ active: lab.dir === -1 }" @click="actions.setDir(-1)">↺ 向左倾</button>
      </div>
      <button class="btn btn-primary" @click="actions.togglePlay()">
        {{ lab.playing ? '⏸ 暂停' : '▶ 播放' }}
      </button>
      <button class="btn btn-ghost" @click="actions.demoStep()">⏭ 单步</button>
      <button class="btn btn-ghost" @click="actions.demoReset()">↺ 从头重置</button>
      <button class="btn btn-amber btn-sm" @click="actions.jumpPreSpill()">⏮ 回看溢出前一刻</button>
    </div>

    <div class="demo-options">
      <label>步长
        <select :value="lab.stepDeg" @change="actions.setStep(Number(($event.target as HTMLSelectElement).value))">
          <option :value="1">1°</option>
          <option :value="2">2°</option>
          <option :value="3">3°</option>
          <option :value="5">5°</option>
        </select>
      </label>
      <label>转到
        <select :value="lab.maxDeg" @change="actions.setMaxDeg(Number(($event.target as HTMLSelectElement).value))">
          <option :value="45">45°</option>
          <option :value="60">60°</option>
          <option :value="90">90°（水平）</option>
          <option :value="120">120°</option>
          <option :value="180">180°（开口朝下）</option>
        </select>
      </label>
      <span v-if="spillFrame" style="color: #b45309; font-weight: 700">
        首次溢流记录于 {{ spillFrame.theta.toFixed(0) }}°
      </span>
      <span v-else style="color: var(--ink-3)">当前记录范围内尚未溢流</span>
    </div>

    <div class="demo-timeline">
      <div class="timeline-track">
        <input
          class="timeline-range"
          type="range"
          min="0"
          :max="Math.max(0, frameCount - 1)"
          step="1"
          :value="Math.max(0, lab.cursor)"
          aria-label="演示时间轴，拖动回看任意帧"
          @input="onSeek"
        />
        <div class="timeline-marks">
          <span
            v-if="spillIndex >= 0 && frameCount > 1"
            class="timeline-mark"
            :style="{ left: `${(spillIndex / (frameCount - 1)) * 100}%` }"
            :title="`首次溢流帧：θ=${spillFrame?.theta.toFixed(1)}°`"
          >
            溢 {{ spillFrame?.theta.toFixed(0) }}°
          </span>
        </div>
      </div>

      <div class="demo-frame-info">
        <span>帧 <b class="num">{{ Math.max(0, lab.cursor) + 1 }} / {{ frameCount }}</b></span>
        <span>姿态角 <b class="num">{{ lab.theta.toFixed(1) }}°</b></span>
        <span>盒内 <b class="num">{{ lab.V.toFixed(1) }} mL</b></span>
        <span>累计流失 <b class="num" style="color: #b45309">{{ lab.lost.toFixed(1) }} mL</b></span>
        <span :style="{ color: lab.scene.spillActive ? '#b45309' : 'var(--ink-3)', fontWeight: 700 }">
          {{ lab.scene.spillActive ? '● 该帧溢流中' : '○ 该帧未溢流' }}
        </span>
      </div>

      <p class="card-hint" style="margin: 10px 2px 0">
        拖动时间轴可回到任意一帧（水量与流失量一并恢复）；随后切换转动方向再点<b>播放/单步</b>，
        或直接在左侧画布拖动盒子，旧的后续分支会被替换，<b>新结果从选中的那一刻重新计算</b>。
      </p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { state, actions } from '../store'
import { formatTime } from '../lib/time'
import { driftText, virtualReading, REF_ANCHOR } from '../lib/sample'

const simRef = ref(REF_ANCHOR)
const running = ref(true)
let timer: ReturnType<typeof setInterval> | null = null
let last = performance.now()

function tick(): void {
  const now = performance.now()
  const dt = (now - last) / 1000
  last = now
  if (running.value) simRef.value += dt * state.warpSpeed
}

onMounted(() => {
  timer = setInterval(tick, 100)
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})

const speeds = [1, 60, 600, 3600]
</script>

<template>
  <div class="clock-strip" aria-label="页面生成的共同参考钟与两块虚拟练习钟">
    <div class="face">
      <span class="face-dot" style="background: var(--ink-2)"></span>
      <div class="face-main">
        <div class="face-name">共同参考时间 <span class="muted">（页面时钟）</span></div>
        <div class="face-time tnum">{{ formatTime(simRef, 1) }}</div>
      </div>
    </div>

    <div class="face">
      <span class="face-dot" style="background: var(--series-a)"></span>
      <div class="face-main">
        <div class="face-name">练习钟 A · 走快
          <span class="badge badge-a">×{{ state.config.rateA.toFixed(4) }}</span>
        </div>
        <div class="face-time tnum" style="color: var(--series-a)">
          {{ formatTime(virtualReading(simRef, state.config.rateA, state.config.offsetA), 1) }}
        </div>
        <div class="face-rate">{{ driftText(state.config.rateA) }} · 开局偏差 {{ state.config.offsetA > 0 ? '+' : '' }}{{ state.config.offsetA }}s</div>
      </div>
    </div>

    <div class="face">
      <span class="face-dot" style="background: var(--series-b)"></span>
      <div class="face-main">
        <div class="face-name">练习钟 B · 走慢
          <span class="badge badge-b">×{{ state.config.rateB.toFixed(4) }}</span>
        </div>
        <div class="face-time tnum" style="color: var(--series-b)">
          {{ formatTime(virtualReading(simRef, state.config.rateB, state.config.offsetB), 1) }}
        </div>
        <div class="face-rate">{{ driftText(state.config.rateB) }} · 开局偏差 {{ state.config.offsetB > 0 ? '+' : '' }}{{ state.config.offsetB }}s</div>
      </div>
    </div>

    <div class="warp-control">
      <button class="icon-btn" :aria-label="running ? '暂停虚拟钟' : '继续虚拟钟'" @click="running = !running">
        {{ running ? '⏸' : '▶' }}
      </button>
      <span>时间倍率</span>
      <div class="seg" role="group" aria-label="虚拟钟时间倍率">
        <button
          v-for="s in speeds"
          :key="s"
          :class="{ active: state.warpSpeed === s }"
          @click="actions.setWarpSpeed(s)"
        >
          {{ s }}×
        </button>
      </div>
    </div>
  </div>
</template>

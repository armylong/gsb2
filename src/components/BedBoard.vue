<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import BedGrid from './BedGrid.vue'
import { state, act } from '../store'
import { getSample } from '../samples'
import { GAP_META } from '../analysis'
import { ordFromISO, isoFromOrd, fmtMD } from '../date'
import type { ViewMode } from '../types'

const sample = computed(() => getSample(state.sampleId))
const sOrd = computed(() => ordFromISO(sample.value.season.start))
const eOrd = computed(() => ordFromISO(sample.value.season.end))

const modes: { key: ViewMode; label: string }[] = [
  { key: 'plan', label: '当前试法' },
  { key: 'sim', label: '迟开模拟' },
  { key: 'compare', label: '并排对比' },
]

const singleSource = computed<'plan' | 'sim'>(() => (state.mode === 'sim' ? 'sim' : 'plan'))

const playing = ref(false)
let timer: ReturnType<typeof setInterval> | null = null

function stopPlay(): void {
  playing.value = false
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

function togglePlay(): void {
  if (playing.value) {
    stopPlay()
    return
  }
  if (state.cursorOrd >= eOrd.value) act.setCursor(sOrd.value)
  playing.value = true
  timer = setInterval(() => {
    if (state.cursorOrd >= eOrd.value) {
      stopPlay()
      return
    }
    act.setCursor(state.cursorOrd + 1)
  }, 110)
}

onBeforeUnmount(stopPlay)

function onSlider(e: Event): void {
  act.setCursor(Number((e.target as HTMLInputElement).value))
}

function onDateChange(e: Event): void {
  const v = (e.target as HTMLInputElement).value
  if (v) act.setCursor(ordFromISO(v))
}

const kindOrder = ['bridge', 'reserved', 'head', 'tail', 'unplanted'] as const
</script>

<template>
  <section class="card">
    <div class="card-head">
      <h2 class="card-title">① 花坛俯视格子 · 全季游标</h2>
      <span class="card-sub">点格子看该格的开花先后；拖动日期可看任意一天花坛的样子</span>
    </div>

    <div class="bed-toolbar">
      <div class="seg" role="tablist" aria-label="视图模式">
        <button
          v-for="m in modes"
          :key="m.key"
          type="button"
          :class="{ active: state.mode === m.key }"
          @click="act.setMode(m.key)"
        >
          {{ m.label }}
        </button>
      </div>

      <div class="cursor-control">
        <button type="button" class="btn btn-sm" @click="togglePlay">
          {{ playing ? '⏸ 暂停' : '▶ 播放季节' }}
        </button>
        <span class="cursor-label">查看日期</span>
        <input
          type="range"
          aria-label="季节日期游标"
          :min="sOrd"
          :max="eOrd"
          :value="state.cursorOrd"
          @input="onSlider"
        />
        <input
          type="date"
          class="input"
          style="width: 148px; flex: none"
          :value="isoFromOrd(state.cursorOrd)"
          @change="onDateChange"
        />
        <span class="cursor-date">{{ fmtMD(state.cursorOrd) }}</span>
      </div>
    </div>

    <div class="board-stack">
      <BedGrid
        v-if="state.mode !== 'compare'"
        :source="singleSource"
        :label="state.mode === 'sim' ? '迟开模拟（不同品种各偏几天）' : '当前试法（可在右侧改日期/天数/覆盖格数）'"
        tag="每格下方细条 = 该格整季的花期与空档，黑竖线 = 当前日期"
      />
      <template v-else>
        <BedGrid source="plan" label="原计划 / 当前试法" tag="未叠加迟开偏移" />
        <BedGrid source="sim" label="迟开模拟" tag="按品种偏移；带 🔒 的固定花组保持不动" />
      </template>
    </div>

    <div class="bed-legend">
      <span v-for="k in kindOrder" :key="k" class="legend-item">
        <span class="dot" :style="{ background: GAP_META[k].color }"></span>{{ GAP_META[k].label }}
      </span>
      <span class="legend-item">
        <span class="swatch" style="background: #8a8577"></span>花期条（颜色对应花组）
      </span>
      <span class="legend-item">
        <span
          class="swatch"
          :style="{
            backgroundImage:
              'repeating-linear-gradient(45deg, rgba(0,0,0,.28) 0 3px, rgba(0,0,0,0) 3px 7px)',
          }"
        ></span>斜纹 = 空档
      </span>
    </div>
  </section>
</template>

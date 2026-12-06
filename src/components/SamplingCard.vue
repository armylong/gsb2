<script setup lang="ts">
import { computed } from 'vue'
import SliderRow from './SliderRow.vue'
import { state, setSampling, sampleSet, analysis } from '../core/store'

const DT_MIN = 0.001
const DT_MAX = 0.2
const LOG_MIN = Math.log10(DT_MIN)
const LOG_MAX = Math.log10(DT_MAX)
const DT_CHIPS = [0.001, 0.005, 0.01, 0.02, 0.05, 0.1, 0.15]

const dtLog = computed({
  get: () => Math.log10(Math.min(DT_MAX, Math.max(DT_MIN, state.sampling.dt))),
  set: (v: number) => {
    const dt = Number(Math.pow(10, v).toPrecision(3))
    setSampling({ dt })
  },
})

const dtText = computed(() => {
  const ms = state.sampling.dt * 1000
  return ms >= 10 ? `${ms.toFixed(0)} ms` : `${ms.toFixed(1)} ms`
})

function setDt(dt: number): void {
  setSampling({ dt })
}

const count = computed(() => sampleSet.value.count)
const duration = computed(() => sampleSet.value.duration)
const cov = computed(() => analysis.value.coverage)
</script>

<template>
  <section class="card">
    <header class="card-head">
      <h2>采样与显示窗口</h2>
    </header>
    <div class="card-body">
      <div class="slider-row">
        <div class="slider-head">
          <label class="slider-label">采样间距 Δt（对数）</label>
          <div class="num-field">
            <span class="num-value-static">{{ dtText }}</span>
          </div>
        </div>
        <input
          class="range range-log"
          type="range"
          :min="LOG_MIN"
          :max="LOG_MAX"
          step="0.002"
          :value="dtLog"
          :style="{ '--accent': '#7aa2f7', '--fill': ((dtLog - LOG_MIN) / (LOG_MAX - LOG_MIN)) * 100 + '%' }"
          aria-label="采样间距"
          @input="dtLog = Number(($event.target as HTMLInputElement).value)"
        />
        <div class="chip-row">
          <button
            v-for="d in DT_CHIPS"
            :key="d"
            class="chip"
            :class="{ active: Math.abs(state.sampling.dt - d) < d * 0.01 }"
            @click="setDt(d)"
          >
            {{ d * 1000 }}ms
          </button>
        </div>
      </div>

      <SliderRow
        label="显示时间 T"
        unit="s"
        :model-value="state.sampling.windowSec"
        :min="0.2"
        :max="8"
        :step="0.1"
        :digits="1"
        accent="#7aa2f7"
        hint="期望显示的窗口长度；样点按 Δt 取整后实际跨度见下方统计"
        @update:model-value="(v) => setSampling({ windowSec: Math.max(0.2, v) })"
      />

      <dl class="stat-grid">
        <div class="stat">
          <dt>样点总数</dt>
          <dd>{{ count }} <span>个</span></dd>
        </div>
        <div class="stat">
          <dt>实际时长</dt>
          <dd>{{ duration.toFixed(2) }} <span>s</span></dd>
        </div>
        <div class="stat">
          <dt>CH1 样点/周期</dt>
          <dd :class="{ warn: cov.spp1 < 8 }">{{ cov.spp1.toFixed(1) }}</dd>
        </div>
        <div class="stat">
          <dt>CH2 样点/周期</dt>
          <dd :class="{ warn: cov.spp2 < 8 }">{{ cov.spp2.toFixed(1) }}</dd>
        </div>
      </dl>
    </div>
  </section>
</template>

<style scoped>
.num-value-static {
  font-family: var(--mono);
  font-size: 12.5px;
  color: var(--ink-1);
  padding: 2px 6px;
}
.chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 7px;
}
.chip {
  font-family: var(--mono);
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--field);
  color: var(--ink-2);
  cursor: pointer;
  transition: all 0.15s;
}
.chip:hover {
  border-color: #7aa2f7;
  color: var(--ink-1);
}
.chip.active {
  background: rgba(122, 162, 247, 0.18);
  border-color: #7aa2f7;
  color: #b8ccff;
}
.range-log {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 18px;
  background: transparent;
  cursor: pointer;
  margin: 0;
}
.range-log::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 2px;
  background: linear-gradient(to right, var(--accent) 0%, var(--accent) var(--fill, 50%), rgba(148, 163, 184, 0.22) var(--fill, 50%), rgba(148, 163, 184, 0.22) 100%);
}
.range-log::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 14px;
  height: 14px;
  margin-top: -5px;
  border-radius: 50%;
  background: #e8f0fb;
  border: 2.5px solid var(--accent);
}
.range-log::-moz-range-track {
  height: 4px;
  border-radius: 2px;
  background: rgba(148, 163, 184, 0.22);
}
.range-log::-moz-range-progress {
  height: 4px;
  border-radius: 2px;
  background: var(--accent);
}
.range-log::-moz-range-thumb {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #e8f0fb;
  border: 2.5px solid var(--accent);
}
.stat-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px;
  margin: 10px 0 0;
}
.stat {
  background: var(--field);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 7px 10px;
}
.stat dt {
  font-size: 10.5px;
  color: var(--ink-3);
  margin-bottom: 2px;
}
.stat dd {
  margin: 0;
  font-family: var(--mono);
  font-size: 15px;
  color: var(--ink-1);
}
.stat dd span {
  font-size: 11px;
  color: var(--ink-3);
}
.stat dd.warn {
  color: var(--warn);
}
</style>

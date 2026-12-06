<script setup lang="ts">
import { computed } from 'vue'
import { state, sampleSet, probeIndex, togglePlay, stepBy, seekIndex } from '../core/store'
import { formatTime } from '../core/signal'

const count = computed(() => sampleSet.value.count)
const idx = probeIndex
const probeT = computed(() => state.probeT)

function onScrub(e: Event): void {
  state.playing = false
  seekIndex(Number((e.target as HTMLInputElement).value))
}
</script>

<template>
  <section class="transport card">
    <div class="transport-buttons">
      <button
        class="play-btn"
        :class="{ playing: state.playing }"
        :title="state.playing ? '暂停（空格）' : '播放（空格）'"
        @click="togglePlay"
      >
        <span v-if="state.playing">❚❚</span>
        <span v-else>▶</span>
      </button>
      <button class="step-btn" title="上一个样点（←，Shift 一次 10 点）" @click="stepBy(-1)">◀|</button>
      <button class="step-btn" title="下一个样点（→，Shift 一次 10 点）" @click="stepBy(1)">|▶</button>
    </div>

    <div class="scrub-wrap">
      <input
        class="scrub"
        type="range"
        min="0"
        :max="count - 1"
        step="1"
        :value="idx"
        aria-label="探针样点位置"
        @input="onScrub"
      />
      <div class="scrub-meta">
        <span>最近样点 <b>#{{ idx }}</b> / {{ count - 1 }}</span>
        <span>t = <b>{{ formatTime(probeT, 3) }}</b></span>
        <span class="kbd-hint">← → 逐点 · 空格 播放/暂停</span>
      </div>
    </div>

    <div class="transport-right">
      <label class="speed-field">
        速度
        <select v-model.number="state.playSpeed">
          <option :value="0.1">0.1×</option>
          <option :value="0.25">0.25×</option>
          <option :value="0.5">0.5×</option>
          <option :value="1">1×</option>
          <option :value="2">2×</option>
        </select>
      </label>
      <div class="toggle-group">
        <label class="mini-switch" title="显示理想连续正弦曲线">
          <input type="checkbox" v-model="state.scales.showIdeal" />
          <span>理想曲线</span>
        </label>
        <label class="mini-switch" title="标出理想峰、样点峰与漏峰">
          <input type="checkbox" v-model="state.scales.markers" />
          <span>峰标记</span>
        </label>
        <label class="mini-switch" title="XY 图上的中心十字与椭圆截距点">
          <input type="checkbox" v-model="state.scales.geometry" />
          <span>几何辅助</span>
        </label>
      </div>
    </div>
  </section>
</template>

<style scoped>
.transport {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 10px 14px;
  margin-bottom: 14px;
  flex-wrap: wrap;
}
.transport-buttons {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.play-btn {
  width: 42px;
  height: 42px;
  border-radius: 50%;
  border: 1px solid rgba(122, 162, 247, 0.6);
  background: linear-gradient(160deg, #2f4b86, #1b2c52);
  color: #eaf1ff;
  font-size: 15px;
  cursor: pointer;
  display: grid;
  place-items: center;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.4);
  transition: transform 0.12s, box-shadow 0.12s;
}
.play-btn:hover {
  transform: scale(1.05);
}
.play-btn.playing {
  background: linear-gradient(160deg, #8a5a1e, #5c3c10);
  border-color: rgba(232, 176, 75, 0.7);
}
.step-btn {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--field);
  color: var(--ink-1);
  font-size: 12px;
  cursor: pointer;
}
.step-btn:hover {
  border-color: var(--accent-blue);
}
.scrub-wrap {
  flex: 1;
  min-width: 220px;
}
.scrub {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 20px;
  background: transparent;
  cursor: pointer;
  margin: 0;
}
.scrub::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 2px;
  background: rgba(148, 163, 184, 0.25);
}
.scrub::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 15px;
  height: 15px;
  margin-top: -5.5px;
  border-radius: 50%;
  background: #fff;
  border: 3px solid #7aa2f7;
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.6);
}
.scrub::-moz-range-track {
  height: 4px;
  border-radius: 2px;
  background: rgba(148, 163, 184, 0.25);
}
.scrub::-moz-range-thumb {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #fff;
  border: 3px solid #7aa2f7;
}
.scrub-meta {
  display: flex;
  gap: 14px;
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--ink-3);
  margin-top: 1px;
  flex-wrap: wrap;
}
.scrub-meta b {
  color: var(--ink-1);
  font-weight: 600;
}
.kbd-hint {
  color: var(--ink-3);
  opacity: 0.8;
}
.transport-right {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}
.speed-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ink-3);
}
.speed-field select {
  background: var(--field);
  border: 1px solid var(--border);
  color: var(--ink-1);
  border-radius: 6px;
  font-size: 12px;
  padding: 4px 6px;
  outline: none;
  cursor: pointer;
}
.toggle-group {
  display: flex;
  gap: 10px;
}
.mini-switch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--ink-2);
  cursor: pointer;
  white-space: nowrap;
}
.mini-switch input {
  accent-color: #7aa2f7;
  width: 14px;
  height: 14px;
  cursor: pointer;
}
@media (max-width: 900px) {
  .kbd-hint {
    display: none;
  }
}
</style>

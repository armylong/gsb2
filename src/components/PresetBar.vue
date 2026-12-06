<script setup lang="ts">
import { computed } from 'vue'
import { PRESETS, type Preset } from '../core/presets'
import { state, applyPreset } from '../core/store'

const activeStory = computed<Preset | null>(() => PRESETS.find((p) => p.id === state.activePreset) ?? null)

function load(p: Preset): void {
  applyPreset(p)
}
</script>

<template>
  <section class="preset-bar card">
    <div class="preset-intro">
      <span class="preset-kicker">练习样例</span>
      <p>波形全部由本机生成。点一个样例载入参数与采样设置，也可以随时拖动滑块自由实验。</p>
    </div>
    <div class="preset-cards">
      <button
        v-for="p in PRESETS"
        :key="p.id"
        class="preset-card"
        :class="{ active: state.activePreset === p.id }"
        @click="load(p)"
      >
        <svg class="preset-icon" viewBox="0 0 64 40" aria-hidden="true">
          <!-- 接近直线：小相位差的扁椭圆 -->
          <template v-if="p.id === 'line'">
            <ellipse cx="32" cy="20" rx="26" ry="4.2" transform="rotate(-12 32 20)" fill="none" stroke="#3fc6d8" stroke-width="1.8" />
            <line x1="8" y1="32" x2="56" y2="8" stroke="#e8b04b" stroke-width="1" stroke-dasharray="3 3" opacity="0.7" />
          </template>
          <!-- 整圈附近跳刻度：近圆 + 粗采样点 -->
          <template v-else-if="p.id === 'tick'">
            <circle cx="32" cy="20" r="15" fill="none" stroke="#b794f4" stroke-width="1.4" opacity="0.75" />
            <polygon
              points="32,5 42.6,9.4 47,20 42.6,30.6 32,35 21.4,30.6 17,20 21.4,9.4"
              fill="none"
              stroke="#e8b04b"
              stroke-width="1.6"
            />
            <circle cx="32" cy="5" r="2.4" fill="#f87171" />
          </template>
          <!-- 不同频率 1:2 双环 -->
          <template v-else>
            <path
              d="M32 5 C46 5 52 13 52 20 C52 27 46 35 32 35 C18 35 12 27 12 20 C12 13 18 5 32 5 Z M32 5 C24 12 24 28 32 35 C40 28 40 12 32 5 Z"
              fill="none"
              stroke="#dce7f5"
              stroke-width="1.7"
            />
          </template>
        </svg>
        <span class="preset-title">{{ p.title }}</span>
        <span class="preset-caption">{{ p.caption }}</span>
      </button>
    </div>
    <p v-if="activeStory" class="preset-story">{{ activeStory.story }}</p>
  </section>
</template>

<style scoped>
.preset-bar {
  padding: 14px 16px 12px;
  margin-bottom: 14px;
}
.preset-intro {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 11px;
}
.preset-kicker {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.18em;
  color: var(--accent-blue);
  text-transform: uppercase;
}
.preset-intro p {
  margin: 0;
  font-size: 12.5px;
  color: var(--ink-3);
}
.preset-cards {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}
.preset-card {
  display: grid;
  grid-template-columns: 64px 1fr;
  grid-template-rows: auto auto;
  align-items: center;
  gap: 2px 10px;
  text-align: left;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: linear-gradient(160deg, rgba(20, 32, 56, 0.7), rgba(11, 18, 32, 0.7));
  cursor: pointer;
  color: inherit;
  transition: border-color 0.15s, transform 0.15s, box-shadow 0.15s;
}
.preset-card:hover {
  border-color: rgba(122, 162, 247, 0.6);
  transform: translateY(-1px);
}
.preset-card.active {
  border-color: var(--accent-blue);
  box-shadow: 0 0 0 1px rgba(122, 162, 247, 0.45), 0 8px 24px rgba(0, 0, 0, 0.35);
  background: linear-gradient(160deg, rgba(30, 46, 82, 0.85), rgba(13, 22, 40, 0.85));
}
.preset-icon {
  grid-row: 1 / 3;
  width: 64px;
  height: 40px;
}
.preset-title {
  font-size: 13.5px;
  font-weight: 650;
  color: var(--ink-1);
}
.preset-caption {
  font-size: 11px;
  font-family: var(--mono);
  color: var(--ink-3);
}
.preset-story {
  margin: 11px 0 0;
  padding: 9px 12px;
  border-radius: 8px;
  background: rgba(122, 162, 247, 0.08);
  border: 1px solid rgba(122, 162, 247, 0.22);
  font-size: 12px;
  line-height: 1.75;
  color: var(--ink-2);
}
@media (max-width: 720px) {
  .preset-cards {
    grid-template-columns: 1fr;
  }
}
</style>

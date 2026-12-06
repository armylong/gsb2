<script setup lang="ts">
import { computed } from 'vue'
import { setLongPressMs, useDesk, type PageId } from '../stores/useDesk'
import { addLog } from '../stores/useDesk'

const props = defineProps<{ pageId: PageId; label?: string }>()
const desk = useDesk(props.pageId)

const presets = [
  { ms: 180, label: '180ms · 易触发' },
  { ms: 420, label: '420ms · 标准' },
  { ms: 800, label: '800ms · 难触发' },
]

const sliderValue = computed({
  get: () => desk.longPressMs,
  set: (v: number) => setLongPressMs(desk, v, false),
})

function onSliderChange(): void {
  addLog(desk, {
    stationId: 'page',
    stationLabel: '练习页',
    kind: 'setting',
    tone: 'action',
    message: `长按时长确定为 ${desk.longPressMs}ms（${props.pageId === 'scroll' ? '纵向滚动页' : '密集按钮页'}独立设置）`,
  })
}
</script>

<template>
  <div class="duration-setting" data-testid="duration-setting">
    <div class="duration-setting__head">
      <label class="duration-setting__label" :for="`lp-${pageId}`">
        {{ label ?? '长按时长阈值（本页独立）' }}
      </label>
      <span class="duration-setting__value" data-testid="duration-value">{{ desk.longPressMs }}ms</span>
    </div>
    <input
      :id="`lp-${pageId}`"
      v-model.number="sliderValue"
      class="duration-setting__slider"
      type="range"
      min="150"
      max="1000"
      step="10"
      :data-testid="`duration-slider-${pageId}`"
      @change="onSliderChange"
    />
    <div class="duration-setting__presets">
      <button
        v-for="p in presets"
        :key="p.ms"
        type="button"
        class="duration-preset"
        :class="{ 'duration-preset--active': desk.longPressMs === p.ms }"
        @click="setLongPressMs(desk, p.ms)"
      >
        {{ p.label }}
      </button>
    </div>
    <p class="duration-setting__hint">
      调到 <strong>150ms</strong> 可以试「边界」：短按稍微久一点就会打开选择；调到
      <strong>1000ms</strong> 则很容易在阈值前松手。两页的设置互不影响，并会记住。
    </p>
  </div>
</template>

<style scoped>
.duration-setting {
  border: 1px solid #e0cdb2;
  background: #fffaf0;
  border-radius: 16px;
  padding: 14px 16px;
}

.duration-setting__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.duration-setting__label {
  font-size: 14px;
  font-weight: 800;
  color: #4a2f22;
}

.duration-setting__value {
  font-size: 20px;
  font-weight: 900;
  color: #c0392b;
  font-variant-numeric: tabular-nums;
}

.duration-setting__slider {
  width: 100%;
  margin: 12px 0 6px;
  accent-color: #b03a2e;
  cursor: pointer;
  height: 28px;
}

.duration-setting__presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.duration-preset {
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  padding: 6px 10px;
  border-radius: 999px;
  border: 1.5px solid #d9c3a8;
  background: #fff;
  color: #7a5236;
  cursor: pointer;
}

.duration-preset:hover { background: #f6ead6; }

.duration-preset--active {
  background: #6f4430;
  border-color: #6f4430;
  color: #fff8ec;
}

.duration-setting__hint {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: #8a6a4c;
}
</style>

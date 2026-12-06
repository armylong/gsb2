<script setup lang="ts">
import { computed } from 'vue'
import SliderRow from './SliderRow.vue'
import { state, setChannel } from '../core/store'
import { CHANNEL_META } from '../core/signal'

const props = defineProps<{ channel: 1 | 2 }>()

const meta = computed(() => CHANNEL_META[props.channel - 1])
const ch = computed(() => (props.channel === 1 ? state.params.ch1 : state.params.ch2))

function patch(p: Partial<{ amplitude: number; phaseDeg: number; offset: number; frequency: number }>): void {
  setChannel(props.channel, p)
}
</script>

<template>
  <section class="card channel-card" :style="{ '--ch': meta.color, '--ch-bright': meta.bright }">
    <header class="card-head channel-head">
      <span class="ch-dot" :style="{ background: meta.color, boxShadow: `0 0 8px ${meta.color}` }"></span>
      <h2>{{ meta.name }} <span class="ch-tag">{{ meta.short }}</span></h2>
      <span class="ch-formula">u{{ channel }} = DC{{ channel }} + A{{ channel }}·sin(…)</span>
    </header>
    <div class="card-body">
      <SliderRow
        label="振幅 A"
        unit="V"
        :model-value="ch.amplitude"
        :min="0"
        :max="3"
        :step="0.01"
        :digits="2"
        :num-max="10"
        :accent="meta.color"
        hint="振幅为 0 时该路变成纯直流，相位差读数不适用"
        @update:model-value="(v) => patch({ amplitude: Math.max(0, v) })"
      />
      <SliderRow
        label="初始相位 φ"
        unit="°"
        :model-value="ch.phaseDeg"
        :min="0"
        :max="360"
        :step="1"
        :digits="0"
        :accent="meta.color"
        hint="t = 0 时的正弦相位；两路相位差 Δφ = φ₂ − φ₁"
        @update:model-value="(v) => patch({ phaseDeg: v })"
      />
      <SliderRow
        label="直流偏移 DC"
        unit="V"
        :model-value="ch.offset"
        :min="-2"
        :max="2"
        :step="0.01"
        :digits="2"
        :num-min="-10"
        :num-max="10"
        :accent="meta.color"
        hint="直流偏移只移动图形中心，不改变椭圆形状"
        @update:model-value="(v) => patch({ offset: v })"
      />
      <SliderRow
        label="频率 f"
        unit="Hz"
        :model-value="ch.frequency"
        :min="0.1"
        :max="5"
        :step="0.01"
        :digits="2"
        :accent="meta.color"
        hint="两路频率不同时李萨如图不闭合，相位差读数不适用"
        @update:model-value="(v) => patch({ frequency: Math.max(0.01, v) })"
      />
    </div>
  </section>
</template>

<style scoped>
.channel-head {
  gap: 8px;
}
.ch-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex: none;
}
.ch-tag {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--ch-bright);
  background: color-mix(in srgb, var(--ch) 18%, transparent);
  border: 1px solid color-mix(in srgb, var(--ch) 45%, transparent);
  border-radius: 4px;
  padding: 1px 5px;
  margin-left: 4px;
}
.ch-formula {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--ink-3);
  white-space: nowrap;
}
</style>

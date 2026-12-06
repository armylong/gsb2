<script setup lang="ts">
import { computed } from 'vue'
import type { DemoStore } from '../store'

const props = defineProps<{ store: DemoStore }>()
const s = props.store

const presets = [
  { value: 'ideal', label: '理想比例' },
  { value: 'skew', label: '轻微歪斜' },
  { value: 'bad', label: '含错误采样' },
]

const errorParts = computed(() => {
  const parts: string[] = []
  if (s.device.offsetX !== 0 || s.device.offsetY !== 0) parts.push('偏移')
  if (Math.abs(s.device.scale - 1) > 0.0005) parts.push('缩放')
  if (Math.abs(s.device.shear) > 0.0005) parts.push('倾斜')
  if (Math.abs(s.device.rotationDeg) > 0.05) parts.push('旋转')
  return parts.length > 0 ? parts.join(' + ') : '无偏差'
})

function num(e: Event): number {
  return Number((e.target as HTMLInputElement).value)
}
</script>

<template>
  <section class="panel card">
    <header class="card-head">
      <h2 class="panel-title">设备偏差（虚构屏）</h2>
      <span class="chip">{{ errorParts }}</span>
    </header>

    <div class="body">
      <div class="preset-row" role="group" aria-label="演示预设">
        <button
          v-for="p in presets"
          :key="p.value"
          class="btn btn-sm"
          :class="{ 'btn-primary': s.presetId === p.value }"
          :aria-pressed="s.presetId === p.value"
          @click="s.loadDemo(p.value as 'ideal' | 'skew' | 'bad')"
        >
          {{ p.label }}
        </button>
      </div>

      <div class="grid2">
        <label class="field">
          <span class="field-label">X 偏移 <b>{{ s.device.offsetX.toFixed(0) }}</b></span>
          <input
            type="range"
            min="-120"
            max="120"
            step="1"
            :value="s.device.offsetX"
            @input="s.setDevice({ offsetX: num($event) })"
          />
        </label>
        <label class="field">
          <span class="field-label">Y 偏移 <b>{{ s.device.offsetY.toFixed(0) }}</b></span>
          <input
            type="range"
            min="-120"
            max="120"
            step="1"
            :value="s.device.offsetY"
            @input="s.setDevice({ offsetY: num($event) })"
          />
        </label>
        <label class="field">
          <span class="field-label">缩放 <b>{{ (s.device.scale * 100).toFixed(0) }}%</b></span>
          <input
            type="range"
            min="0.85"
            max="1.15"
            step="0.005"
            :value="s.device.scale"
            @input="s.setDevice({ scale: num($event) })"
          />
        </label>
        <label class="field">
          <span class="field-label">倾斜（剪切）<b>{{ (s.device.shear * 100).toFixed(1) }}%</b></span>
          <input
            type="range"
            min="-0.12"
            max="0.12"
            step="0.002"
            :value="s.device.shear"
            @input="s.setDevice({ shear: num($event) })"
          />
        </label>
        <label class="field">
          <span class="field-label">设备旋转 <b>{{ s.device.rotationDeg.toFixed(1) }}°</b></span>
          <input
            type="range"
            min="-15"
            max="15"
            step="0.5"
            :value="s.device.rotationDeg"
            @input="s.setDevice({ rotationDeg: num($event) })"
          />
        </label>
        <label class="field">
          <span class="field-label">传感器噪声 σ <b>{{ s.noiseSigma.toFixed(1) }}</b></span>
          <input type="range" min="0" max="6" step="0.1" :value="s.noiseSigma" @input="s.noiseSigma = num($event)" />
        </label>
      </div>

      <div class="actions">
        <button class="btn btn-primary" @click="s.captureAll()">全部采一遍</button>
        <button class="btn" @click="s.resetSamples()">清空样本</button>
        <button class="btn btn-ghost" @click="s.resetDevice()">复位偏差</button>
        <button class="btn btn-ghost" @click="s.rotationOnlyDrill(6)">只旋转 6° 试一次</button>
      </div>

      <p class="note">
        这些是“想象出来的设备”上报的误差：偏移、缩放、倾斜可以任意组合。仿真只负责产生读数，标定算法看不到这些参数。
      </p>
    </div>
  </section>
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px 0;
}

.body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 10px 14px 14px;
}

.preset-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.grid2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px 16px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.note {
  margin: 0;
}
</style>

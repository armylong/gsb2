<script setup lang="ts">
import type { DemoStore } from '../store'

const props = defineProps<{ store: DemoStore }>()
const s = props.store
</script>

<template>
  <section class="panel card" aria-label="旋转演示">
    <header class="card-head">
      <h2 class="panel-title">旋转单独试</h2>
      <span class="chip">{{ s.device.rotationDeg.toFixed(1) }}°</span>
    </header>
    <div class="body">
      <label class="field">
        <span class="field-label">旋转角度 <b>{{ s.device.rotationDeg.toFixed(1) }}°</b></span>
        <input
          type="range"
          min="-15"
          max="15"
          step="0.5"
          :value="s.device.rotationDeg"
          @input="s.setDevice({ rotationDeg: Number(($event.target as HTMLInputElement).value) })"
        />
      </label>

      <div class="actions">
        <button class="btn btn-sm" @click="s.rotationOnlyDrill(6)">只留 6° 旋转，重采</button>
        <button class="btn btn-sm btn-ghost" @click="s.resetDevice()">复位全部偏差</button>
      </div>

      <p class="note">
        旋转是唯一可以单独分离出来的成分：把偏移、缩放、倾斜都清零，只剩旋转，重采一遍，可以看到旋转本身会被
        仿射矩阵完整吸收。它和倾斜不同——倾斜无法用旋转抵消，所以需要样本同时覆盖横向与纵向。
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
  gap: 10px;
  padding: 10px 14px 14px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.note {
  margin: 0;
}
</style>

<script setup lang="ts">
import { computed } from 'vue'
import { invalidateAll, regenerateSeats, state } from '../store'

const cfg = state.seatConfig

const selectedSeat = computed(() => state.seats.find((s) => s.id === state.selectedSeatId) ?? null)

function onSeatField(field: 'floorZ' | 'eyeAboveFloor', e: Event): void {
  const v = Number((e.target as HTMLInputElement).value)
  if (!Number.isFinite(v) || !selectedSeat.value) return
  selectedSeat.value[field] = v
  invalidateAll()
}
</script>

<template>
  <div class="panel">
    <h2>座位</h2>
    <div class="grid">
      <label>排数 <input type="number" min="1" max="12" v-model.number="cfg.rows" /></label>
      <label>每排 <input type="number" min="1" max="20" v-model.number="cfg.perRow" /></label>
      <label>座距 <input type="number" step="0.1" v-model.number="cfg.seatSpacing" /></label>
      <label>排距 <input type="number" step="0.1" v-model.number="cfg.rowSpacing" /></label>
      <label>首排距台口 <input type="number" step="0.1" v-model.number="cfg.firstRowGap" /></label>
      <label>每排抬升 <input type="number" step="0.05" v-model.number="cfg.riserStep" /></label>
      <label>首排地面高 <input type="number" step="0.05" v-model.number="cfg.baseFloorZ" /></label>
      <label>眼高(离地面) <input type="number" step="0.05" v-model.number="cfg.eyeAboveFloor" /></label>
      <button @click="regenerateSeats">重排座位</button>
    </div>
    <template v-if="selectedSeat">
      <h3>选中: {{ selectedSeat.label }}</h3>
      <div class="grid">
        <label>地面高
          <input type="number" step="0.05" :value="selectedSeat.floorZ" @input="onSeatField('floorZ', $event)" />
        </label>
        <label>眼高
          <input type="number" step="0.05" :value="selectedSeat.eyeAboveFloor" @input="onSeatField('eyeAboveFloor', $event)" />
        </label>
      </div>
    </template>
  </div>
</template>

<style scoped>
.grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  align-items: center;
  font-size: 12px;
}
.grid label { display: flex; align-items: center; gap: 3px; color: #6b6558; }
</style>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ColorKey } from '../types'
import { COLOR_ORDER, PALETTE } from '../domain/colors'
import { addStep, state } from '../store'

const dyeColors = COLOR_ORDER.filter((c) => c !== 'white')
const chosenDye = ref<ColorKey>('blue')

const hasSelection = computed(() => state.selectedIds.length > 0)

function wax() {
  if (!hasSelection.value) return
  addStep('wax', { regionIds: [...state.selectedIds] })
}
function unwax() {
  if (!hasSelection.value) return
  addStep('unwax', { regionIds: [...state.selectedIds] })
}
function dye() {
  addStep('dye', { regionIds: [], dye: chosenDye.value })
}
</script>

<template>
  <section class="toolbar">
    <div class="tool-group">
      <button type="button" class="tool-btn wax" :disabled="!hasSelection" @click="wax">
        <span class="tool-ico">🖌</span>
        盖蜡
        <small>对 {{ state.selectedIds.length }} 个选区封护</small>
      </button>
      <button type="button" class="tool-btn unwax" :disabled="!hasSelection" @click="unwax">
        <span class="tool-ico">🧽</span>
        去蜡
        <small>只影响之后的染色</small>
      </button>
    </div>

    <div class="tool-group dye-group">
      <label class="dye-label">全布浸染</label>
      <div class="dye-row">
        <button
          v-for="c in dyeColors"
          :key="c"
          type="button"
          :class="['dye-swatch', { active: chosenDye === c }]"
          :style="{ background: PALETTE[c].hex }"
          :title="PALETTE[c].name"
          @click="chosenDye = c"
        >
          {{ PALETTE[c].name }}
        </button>
      </div>
      <button type="button" class="tool-btn dye" @click="dye">
        入「{{ PALETTE[chosenDye].name }}」缸
        <small>只改变露着的区域</small>
      </button>
    </div>
  </section>
</template>

<style scoped>
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  align-items: stretch;
  background: #fffdf7;
  border: 1px solid #e2dccd;
  border-radius: 10px;
  padding: 10px 12px;
}
.tool-group {
  display: flex;
  gap: 8px;
  align-items: stretch;
}
.dye-group {
  flex-direction: column;
  gap: 6px;
  border-left: 1px solid #e2dccd;
  padding-left: 14px;
}
.tool-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 104px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1.5px solid #c9c0b0;
  background: #fff;
  cursor: pointer;
  font-size: 13.5px;
  font-weight: 700;
  color: #2b2620;
}
.tool-btn small {
  font-weight: 400;
  font-size: 11px;
  color: #8a8175;
}
.tool-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.tool-btn.wax {
  border-color: #b09a6a;
  background: #faf3e3;
}
.tool-btn.unwax {
  border-color: #8fb6dd;
  background: #f0f6fc;
}
.tool-btn.dye {
  border-color: #c98a80;
  background: #fdf1ef;
  align-self: flex-start;
}
.tool-ico {
  font-size: 18px;
}
.dye-label {
  font-size: 12.5px;
  font-weight: 700;
  color: #5c554b;
}
.dye-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.dye-swatch {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 2px solid rgba(0, 0, 0, 0.18);
  color: transparent;
  font-size: 1px;
  cursor: pointer;
  position: relative;
}
.dye-swatch.active {
  outline: 3px solid #0b6bcb;
  outline-offset: 1px;
}
</style>

<script setup lang="ts">
import { computed } from 'vue'
import { SLOT_ROLE_LABEL, type ImposedCell } from '../imposition/engine'

const props = defineProps<{
  cell: ImposedCell
  selected: boolean
}>()

const emit = defineEmits<{ select: [cell: ImposedCell] }>()

const info = computed(() => props.cell.slotInfo)
const classes = computed(() => ({
  'cell-card': true,
  blank: info.value.blank,
  selected: props.selected,
  upside: !props.cell.up,
}))
</script>

<template>
  <button
    type="button"
    :class="classes"
    class="cell-card"
    :title="info.blank ? info.blankNote ?? '补白页' : `逻辑第 ${info.logicalPage} 页`"
    @click="emit('select', cell)"
  >
    <span class="cell-top">
      <span class="orient-arrow" :class="{ down: !cell.up }">{{ cell.orientationArrow }}</span>
      <span class="orient-text">{{ cell.up ? '正立' : '倒置' }}</span>
    </span>

    <span class="cell-number">
      <template v-if="info.blank">空白</template>
      <template v-else>{{ info.logicalPage }}</template>
    </span>

    <span class="cell-role">
      {{ info.blank ? (info.blankNote ?? '补白') : SLOT_ROLE_LABEL[info.role] }}
    </span>

    <span class="cell-spine">
      <span class="spine-arrow">{{ cell.spineArrow }}</span>
      <span class="spine-text">朝中缝</span>
    </span>

    <span class="cell-padded">补齐位 #{{ info.paddedIndex }}</span>
  </button>
</template>

<style scoped>
.cell-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 132px;
  min-height: 168px;
  padding: 10px 12px;
  border: 2px solid #2f3b52;
  border-radius: 10px;
  background: #ffffff;
  color: #1d2735;
  cursor: pointer;
  font: inherit;
  transition: border-color 0.15s, box-shadow 0.15s, transform 0.15s;
}
.cell-card:hover {
  border-color: #4f7cff;
  transform: translateY(-1px);
}
.cell-card.selected {
  border-color: #d9480f;
  box-shadow: 0 0 0 3px rgba(217, 72, 15, 0.25);
}
.cell-card.blank {
  background: repeating-linear-gradient(
    45deg,
    #f4f6fa,
    #f4f6fa 8px,
    #e6eaf2 8px,
    #e6eaf2 16px
  );
  border-style: dashed;
  color: #667085;
}
.cell-card.upside .cell-number {
  transform: rotate(180deg);
  color: #8a4b08;
}
.cell-top {
  display: flex;
  align-items: center;
  gap: 6px;
  align-self: stretch;
}
.orient-arrow {
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
  color: #15613b;
}
.orient-arrow.down {
  color: #b42318;
}
.orient-text {
  font-size: 12px;
  color: #475467;
}
.cell-number {
  font-size: 40px;
  font-weight: 800;
  line-height: 1.1;
  display: inline-block;
}
.cell-role {
  font-size: 12px;
  background: #eef2ff;
  border-radius: 999px;
  padding: 2px 10px;
  color: #3538cd;
}
.cell-card.blank .cell-role {
  background: #f2f4f7;
  color: #667085;
}
.cell-spine {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: #475467;
}
.spine-arrow {
  font-size: 16px;
  font-weight: 700;
  color: #4f7cff;
}
.cell-padded {
  font-size: 11px;
  color: #98a2b3;
}
</style>

<script setup lang="ts">
/**
 * 检查弹窗里用的单列迷你条：和正式帖纸同一个 GridCell，
 * 只是格子固定小一号，保证「相邻两列怎么摆」所见即所得。
 */
import GridCell from './GridCell.vue'
import type { CharRef, Column, Violation } from '../lib/types'

withDefaults(
  defineProps<{
    column: Column
    cellSize?: number
    violations?: Violation[]
    hitOffsets?: Set<number>
    focusOffset?: number | null
  }>(),
  { cellSize: 30 },
)

const emit = defineEmits<{
  (e: 'char-click', ch: CharRef): void
  (e: 'violation-click', v: Violation): void
}>()

function violationForCell(cellId: string, violations: Violation[] | undefined): Violation | null {
  return violations?.find((v) => v.cellId === cellId) ?? null
}
</script>

<template>
  <div
    class="column column--mini"
    :style="{ '--rows': String(column.slots.length), '--cell': `${cellSize}px` }"
  >
    <GridCell
      v-for="slot in column.slots"
      :key="slot.row"
      :slot="slot"
      :violation="slot.cell ? violationForCell(slot.cell.id, violations) : null"
      :hit-offsets="hitOffsets"
      :focus-offset="focusOffset"
      @char-click="(ch) => emit('char-click', ch)"
      @violation-click="(v) => emit('violation-click', v)"
    />
  </div>
</template>

<style scoped>
.column--mini {
  border-top-width: 1px;
  border-left-width: 1px;
}
.column--mini .cell {
  border-right-width: 1px;
  border-bottom-width: 1px;
}
.column--mini .kinso-ring__circle {
  border-width: 2px;
}
</style>

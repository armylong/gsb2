<script setup lang="ts">
/**
 * 一张帖（一页）：若干竖列按 row-reverse 排列，
 * 数据顺序 columns[0] 是阅读顺序最右列，CSS 反转后正好右起。
 * cellSize 传数字 -> 屏幕预览用 px；传 'print' -> 打印样式用 mm 自适应。
 */
import { computed } from 'vue'
import GridCell from './GridCell.vue'
import type { CharRef, SheetPage as SheetPageType, Violation } from '../lib/types'

const props = defineProps<{
  page: SheetPageType
  cellSize: number | 'print'
  totalPages: number
  colsPerSheet: number
  violations?: Violation[]
  hitOffsets?: Set<number>
  hitColIndexes?: Set<number>
  focusOffset?: number | null
  flashCellId?: string | null
  inkLight?: boolean
}>()

const emit = defineEmits<{
  (e: 'char-click', ch: CharRef): void
  (e: 'violation-click', v: Violation): void
}>()

const rows = computed(() => props.page.columns[0]?.slots.length ?? 12)

const styleVars = computed<Record<string, string>>(() => {
  const vars: Record<string, string> = {
    '--rows': String(rows.value),
    '--cols': String(props.page.columns.length),
  }
  if (typeof props.cellSize === 'number') vars['--cell'] = `${props.cellSize}px`
  return vars
})

const violationByCell = computed(() => {
  const m = new Map<string, Violation>()
  for (const v of props.violations ?? []) {
    if (v.pageIndex === props.page.index && !m.has(v.cellId)) m.set(v.cellId, v)
  }
  return m
})

function violationForCell(cellId: string): Violation | null {
  return violationByCell.value.get(cellId) ?? null
}
</script>

<template>
  <div class="sheet" :class="{ 'sheet--print': cellSize === 'print' }" :style="styleVars">
    <div class="sheet__paper">
      <div class="sheet__columns">
        <div
          v-for="col in page.columns"
          :key="col.index"
          class="column"
          :class="{ 'column--hit': hitColIndexes?.has(col.index) }"
          :data-col-index="col.index"
        >
          <GridCell
            v-for="slot in col.slots"
            :key="slot.row"
            :slot="slot"
            :violation="slot.cell ? violationForCell(slot.cell.id) : null"
            :hit-offsets="hitOffsets"
            :focus-offset="focusOffset"
            :flash="!!flashCellId && slot.cell?.id === flashCellId"
            :ink-light="inkLight"
            @char-click="(ch) => emit('char-click', ch)"
            @violation-click="(v) => emit('violation-click', v)"
          />
        </div>
      </div>
      <div class="sheet__footer">
        <span>竖排抄帖底稿 · 第 {{ page.index + 1 }} 帖 / 共 {{ totalPages }} 帖</span>
        <span>每列 {{ rows }} 格 · 每帖 {{ colsPerSheet }} 列 · 竖列右起</span>
      </div>
    </div>
  </div>
</template>

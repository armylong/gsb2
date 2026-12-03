<script setup lang="ts">
/**
 * 单个格子：
 * - 空槽渲染为空白格（段间留白 / 列尾补白）
 * - 单字渲染一个楷体范字，可点 -> 定位原稿
 * - 合占格渲染两个字的子位置（数字左右排、标点引号上下排），每个字都可单独点
 * - 违规时在对应字的位置上画可点击的朱砂圈
 */
import { computed } from 'vue'
import type { CharRef, Slot, Violation } from '../lib/types'

const props = defineProps<{
  slot: Slot
  violation?: Violation | null
  hitOffsets?: Set<number>
  focusOffset?: number | null
  flash?: boolean
  inkLight?: boolean
}>()

const emit = defineEmits<{
  (e: 'char-click', ch: CharRef): void
  (e: 'violation-click', v: Violation): void
}>()

const cell = computed(() => props.slot.cell ?? null)
const isPair = computed(() => (cell.value?.chars.length ?? 0) > 1)

function isHit(ch: CharRef): boolean {
  return !!props.hitOffsets?.has(ch.offset)
}
function isFocus(ch: CharRef): boolean {
  return props.focusOffset === ch.offset
}

/** 圈注定位修饰类：合占格时圈到具体那个字的半边 */
const ringClass = computed(() => {
  const v = props.violation
  if (!v || !cell.value) return ''
  if (!isPair.value) return 'kinso-ring--single'
  const dir = cell.value.pairDir === 'h' ? 'h' : 'v'
  return `kinso-ring--pair kinso-ring--pair-${dir}${v.charSlot}`
})

function onCharClick(ch: CharRef) {
  emit('char-click', ch)
}
</script>

<template>
  <div
    class="cell"
    :class="{
      'cell--blank': slot.kind === 'blank',
      'is-hit': cell && cell.chars.some(isHit),
      'is-focus': cell && cell.chars.some(isFocus),
      'cell-flash': flash,
    }"
    :data-cell-id="cell?.id ?? ''"
    :data-row="slot.row"
  >
    <!-- 空白格（留白） -->
    <template v-if="!cell"></template>

    <!-- 单字格 -->
    <button
      v-else-if="!isPair"
      type="button"
      class="glyph"
      :class="{ 'glyph--light': inkLight, 'is-hit': isHit(cell.chars[0]), 'is-focus': isFocus(cell.chars[0]) }"
      :title="`第 ${cell.chars[0].seq + 1} 字「${cell.chars[0].ch}」（点击定位原稿）`"
      @click="onCharClick(cell.chars[0])"
    >
      {{ cell.chars[0].ch }}
    </button>

    <!-- 合占格：两个字各占一个子位置 -->
    <div v-else class="pair" :class="`pair--${cell.pairDir}`">
      <button
        v-for="ch in cell.chars"
        :key="ch.offset"
        type="button"
        class="glyph glyph--pair"
        :class="{ 'glyph--light': inkLight, 'is-hit': isHit(ch), 'is-focus': isFocus(ch) }"
        :title="`合占一格 · 第 ${ch.seq + 1} 字「${ch.ch}」（点击定位原稿）`"
        @click="onCharClick(ch)"
      >
        {{ ch.ch }}
      </button>
    </div>

    <!-- 避头尾圈注（点击查看相邻两列） -->
    <button
      v-if="violation"
      type="button"
      class="kinso-ring"
      :class="ringClass"
      :title="`${violation.rule}（点击查看相邻两列）`"
      @click.stop="emit('violation-click', violation)"
    >
      <span class="kinso-ring__circle"></span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { addrName } from '../engine/address'
import { cellDisplay, cellLines } from '../engine/format'
import { refOccurrences } from '../engine/formula'
import type { useWorkbook } from '../state/workbook'

const props = defineProps<{ wb: ReturnType<typeof useWorkbook> }>()
const wb = props.wb

const draft = ref('')
const focused = ref(false)
const focusedKey = ref('')
const inputEl = ref<HTMLInputElement | null>(null)

const key = computed(() => wb.selectedKey.value)
const cell = computed(() => wb.selectedCell.value)

watch(
  [key, () => cell.value.raw, focused],
  () => {
    if (!focused.value) draft.value = cell.value.raw
  },
  { immediate: true },
)

const status = computed(() => {
  if (!cell.value.kind) return ''
  switch (cell.value.kind) {
    case 'empty':
      return '空格子'
    case 'number':
      return `数字 ${cellDisplay(cell.value)}`
    case 'text':
      return '文字'
    case 'formula':
      if (cell.value.parseError) return `公式有误：${cell.value.parseError}`
      if (cell.value.cycleId !== undefined) return `环形引用 #${cell.value.cycleId}`
      if (cell.value.blockedByCycle) return '被环形引用拖住'
      if (cell.value.evalError) return cell.value.evalError
      return `结果 ${cellDisplay(cell.value)}`
  }
  return ''
})

const occurrences = computed(() => {
  const ast = cell.value.ast
  if (!ast) return []
  return refOccurrences(ast).map((o) => ({
    ...o,
    absRow: o.ref.kind === 'cell' ? o.ref.absRow : o.ref.absStartRow,
    absCol: o.ref.kind === 'cell' ? o.ref.absCol : o.ref.absStartCol,
    isRange: o.ref.kind === 'range',
  }))
})

const detail = computed(() => cellLines(cell.value, key.value))

function commit(): void {
  focused.value = false
  const a = addrFromKey(focusedKey.value)
  if (a && focusedKey.value === wb.selectedKey.value) wb.commitCell(a, draft.value)
  inputEl.value?.blur()
}

function addrFromKey(key: string): { r: number; c: number } | null {
  const m = /^([A-Z]+)([0-9]+)$/.exec(key)
  if (!m) return null
  let c = 0
  for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64
  return { r: Number(m[2]), c }
}

function onFocus(): void {
  focused.value = true
  focusedKey.value = wb.selectedKey.value
  draft.value = cell.value.raw
}

function onBlur(): void {
  if (!focused.value) return
  commit()
}

function onKey(ev: KeyboardEvent): void {
  if (ev.key === 'Enter') {
    ev.preventDefault()
    commit()
  } else if (ev.key === 'Escape') {
    ev.preventDefault()
    draft.value = cell.value.raw
    focused.value = false
    inputEl.value?.blur()
  }
  ev.stopPropagation()
}

function toggle(index: number, which: 'row' | 'col'): void {
  wb.toggleAnchor(index, which)
}

void addrName
</script>

<template>
  <section class="formula-bar">
    <div class="fb-row">
      <span class="cell-tag">{{ key }}</span>
      <span class="fx">fx</span>
      <input
        ref="inputEl"
        v-model="draft"
        class="formula-input"
        spellcheck="false"
        placeholder="数字、=A1+B1、=SUM(A1:A5)…"
        @focus="onFocus"
        @blur="onBlur"
        @keydown="onKey"
      />
      <span class="status" :class="{ bad: cell.parseError || cell.cycleId !== undefined || cell.evalError || cell.blockedByCycle }">{{ status }}</span>
    </div>
    <div v-if="occurrences.length" class="ref-chips">
      <span class="chips-label">引用：</span>
      <button
        v-for="o in occurrences"
        :key="o.index"
        class="chip"
        :class="{ 'chip-range': o.isRange }"
        :title="`点击切换 ${o.text} 的固定方式`"
        @click="toggle(o.index, 'row')"
        @contextmenu.prevent="toggle(o.index, 'col')"
      >
        <span class="chip-text">{{ o.text }}</span>
        <span class="lock-icons">
          <span
            class="lock"
            :class="{ on: o.absCol }"
            title="锁列（$ 在字母前）"
            @click.stop="toggle(o.index, 'col')"
          >栏</span>
          <span
            class="lock"
            :class="{ on: o.absRow }"
            title="锁行（$ 在数字前）"
            @click.stop="toggle(o.index, 'row')"
          >行</span>
        </span>
      </button>
      <span class="chips-hint">点「行」锁住行号，点「栏」锁住列名；也可以直接改输入框里的 $。</span>
    </div>
    <div class="detail-line">
      <span v-for="(d, i) in detail" :key="i" class="detail">{{ d }}</span>
    </div>
  </section>
</template>

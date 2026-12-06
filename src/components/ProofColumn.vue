<script setup lang="ts">
import { ref } from 'vue'
import type { LayoutResult, LayoutLine } from '../engine/types'
import { linesToSource } from '../engine/copy'

const props = defineProps<{
  title: string
  columnKey: 'wide' | 'narrow'
  layout: LayoutResult
  width: number
  min: number
  max: number
  fontSize: number
  critical: { width: number; overflow: boolean }
  selectedTokenId: string | null
  selectedLineKey: string | null
  pushedTokenId: string | null
}>()

const emit = defineEmits<{
  'update:width': [v: number]
  selectLine: [key: string]
  selectToken: [id: string]
}>()

const rootRef = ref<HTMLDivElement | null>(null)

function lineKey(line: LayoutLine): string {
  return `${props.columnKey}:${line.id}`
}

function fragClass(line: LayoutLine, f: LayoutLine['fragments'][number]): string {
  const cls = ['frag']
  if (f.overflow) cls.push('is-overflow')
  if (f.hyphen === 'soft') cls.push('hyp-soft')
  if (f.hyphen === 'hard') cls.push('hyp-hard')
  if (f.tokenId === props.selectedTokenId) cls.push('is-selected')
  if (f.tokenId === props.pushedTokenId) cls.push('is-pushed')
  if (lineKey(line) === props.selectedLineKey) cls.push('line-selected')
  return cls.join(' ')
}

function onWidth(e: Event): void {
  emit('update:width', Number((e.target as HTMLInputElement).value))
}

function onCopy(e: ClipboardEvent): void {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0 || !e.clipboardData) return
  const range = sel.getRangeAt(0)
  const root = rootRef.value
  if (!root) return

  // 收集与选区相交的片段节点，再按源文偏移重建
  const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-src-start]'))
  const hit = nodes.filter((n) => {
    const r = document.createRange()
    r.selectNodeContents(n)
    return range.compareBoundaryPoints(Range.END_TO_START, r) < 0 &&
      range.compareBoundaryPoints(Range.START_TO_END, r) > 0
  })
  if (hit.length === 0) return

  const min = Math.min(...hit.map((n) => Number(n.dataset.srcStart)))
  const max = Math.max(...hit.map((n) => Number(n.dataset.srcEnd)))
  const lines = props.layout.lines.filter(
    (l) =>
      l.fragments.some((f) => f.srcEnd > min) &&
      l.fragments.some((f) => f.srcStart < max),
  )
  const restored = linesToSource(lines)
  e.clipboardData.setData('text/plain', restored)
  e.preventDefault()
}

function copyWholeColumn(): void {
  const text = linesToSource(props.layout.lines)
  void navigator.clipboard?.writeText(text)
}
</script>

<template>
  <section class="proof-col" :class="`col-${columnKey}`">
    <header class="pane-head">
      <h2>{{ title }}</h2>
      <div class="col-controls">
        <label>
          栏宽
          <input
            type="range"
            :min="min"
            :max="max"
            :value="width"
            @input="onWidth"
          />
          <span class="num">{{ width }}px</span>
        </label>
        <span class="num fs">字号 {{ fontSize }}px</span>
        <button class="mini-btn" type="button" @click="copyWholeColumn">
          复制原文
        </button>
      </div>
      <p class="hint">
        临界宽度
        <b :class="{ bad: critical.overflow }">
          {{ critical.overflow ? `>${critical.width}px（仍有溢出）` : `${critical.width}px` }}
        </b>
        · 溢出 {{ layout.overflowCount }} 处
      </p>
    </header>

    <div
      ref="rootRef"
      class="proof-body"
      :style="{ width: width + 'px', fontSize: fontSize + 'px' }"
      @copy="onCopy"
    >
      <div
        v-for="line in layout.lines"
        :key="line.id"
        class="proof-line"
        :class="{
          'is-overflow-line': line.overflow,
          'is-paragraph-start': line.paragraphStart,
          'is-line-selected': lineKey(line) === selectedLineKey,
        }"
        @click="emit('selectLine', lineKey(line))"
      >
        <template v-for="f in line.fragments" :key="f.tokenId + '-' + f.srcStart">
          <span
            :class="fragClass(line, f)"
            :data-token="f.tokenId"
            :data-src-start="f.srcStart"
            :data-src-end="f.srcEnd"
            @click.stop="emit('selectToken', f.tokenId)"
            >{{ f.text }}</span
          >
        </template>
        <span v-if="line.overflow" class="overflow-flag" title="该词没有合法断点，整段溢出">
          ⚠ 无合法断点
        </span>
      </div>
    </div>
  </section>
</template>

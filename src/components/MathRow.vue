<script setup lang="ts">
import { computed } from 'vue'
import type { MathNode, PathStep, RowNode } from '../model/mathModel'
import { normalizeSelection, sameRowPath } from '../model/mathModel'
import type { MathEditor } from '../model/useMathEditor'

const props = defineProps<{
  row: RowNode
  path: PathStep[]
  editor: MathEditor
  depth: number
}>()

defineOptions({ name: 'MathRow' })

function displayText(value: string): string {
  return value.replace(/\*/g, '×')
}

const isCursorRow = computed(() => sameRowPath(props.editor.cursor.value.path, props.path))
const cursorIndex = computed(() => (isCursorRow.value ? props.editor.cursor.value.index : -1))

const selectionRange = computed(() => {
  const sel = props.editor.selection.value
  if (!sel || !sameRowPath(sel.anchor.path, props.path)) return null
  const { start, end } = normalizeSelection(sel)
  return { from: start.index, to: end.index }
})

function gapClass(index: number) {
  return {
    gap: true,
    'gap-caret': isCursorRow.value && cursorIndex.value === index,
    'gap-selected':
      !!selectionRange.value && index >= selectionRange.value.from && index < selectionRange.value.to,
  }
}

function nodeSelected(index: number) {
  const r = selectionRange.value
  return !!r && index >= r.from && index < r.to
}

/** 结构节点是否包含当前光标（用于高亮外框） */
function isStructureActive(index: number): boolean {
  const cur = props.editor.cursor.value.path
  if (cur.length <= props.path.length) return false
  return cur[props.path.length] === index
}

function clickGap(index: number, event: MouseEvent) {
  const cursor = { path: [...props.path], index }
  if (event.shiftKey) {
    props.editor.dragSelect(props.editor.cursor.value, cursor)
  } else {
    props.editor.setCursor(cursor)
  }
}

function onNodeClick(node: MathNode, index: number, event: MouseEvent) {
  if (event.shiftKey) {
    props.editor.dragSelect(props.editor.cursor.value, { path: [...props.path], index: index + 1 })
    return
  }
  if (node.kind === 'text') {
    clickGap(index + 1, event)
    return
  }
  const firstSlot =
    node.kind === 'fraction' ? 'numerator' : node.kind === 'power' ? 'base' : 'children'
  props.editor.setCursor({ path: [...props.path, index, firstSlot], index: 0 })
}

function onDouble(index: number) {
  props.editor.doubleClickAt({ path: [...props.path], index })
}

/** 鼠标按下后拖动选区（限制同一 row） */
function onMouseDown(index: number, event: MouseEvent) {
  if (event.button !== 0) return
  const start = { path: [...props.path], index }
  const move = (ev: MouseEvent) => {
    const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null
    const gapEl = el?.closest('[data-gap-index]') as HTMLElement | null
    if (!gapEl) return
    const gapPath = JSON.parse(gapEl.dataset.gapPath || '[]') as PathStep[]
    if (!sameRowPath(gapPath, props.path)) return
    const gi = Number(gapEl.dataset.gapIndex)
    props.editor.dragSelect(start, { path: gapPath, index: gi })
  }
  const up = () => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
}
</script>

<template>
  <span class="math-row" :class="{ 'cursor-in-row': isCursorRow }">
    <span
      class="gap gap-start"
      :class="gapClass(0)"
      :data-gap-index="0"
      :data-gap-path="JSON.stringify(path)"
      @mousedown="onMouseDown(0, $event)"
      @click="clickGap(0, $event)"
      @dblclick="onDouble(0)"
    ></span>
    <template v-for="(node, index) in row.children" :key="node.id">
      <!-- 字符块 -->
      <span
        v-if="node.kind === 'text'"
        class="node node-text"
        :class="{ selected: nodeSelected(index) }"
        @click="onNodeClick(node, index, $event)"
        @dblclick="onDouble(index)"
        >{{ displayText(node.value) }}</span
      >

      <!-- 分数 -->
      <span
        v-else-if="node.kind === 'fraction'"
        class="node node-fraction"
        :class="{ selected: nodeSelected(index), 'structure-active': isStructureActive(index) }"
        @click.stop="onNodeClick(node, index, $event)"
      >
        <span class="fraction-body">
          <span class="fraction-slot fraction-num">
            <MathRow
              :row="node.numerator"
              :path="[...path, index, 'numerator']"
              :editor="editor"
              :depth="depth + 1"
            />
            <span v-if="node.numerator.children.length === 0" class="empty-hint">分子</span>
          </span>
          <span class="fraction-bar"></span>
          <span class="fraction-slot fraction-den">
            <MathRow
              :row="node.denominator"
              :path="[...path, index, 'denominator']"
              :editor="editor"
              :depth="depth + 1"
            />
            <span v-if="node.denominator.children.length === 0" class="empty-hint">分母</span>
          </span>
        </span>
      </span>

      <!-- 乘方 -->
      <span
        v-else-if="node.kind === 'power'"
        class="node node-power"
        :class="{ selected: nodeSelected(index), 'structure-active': isStructureActive(index) }"
        @click.stop="onNodeClick(node, index, $event)"
      >
        <span class="power-base">
          <MathRow
            :row="node.base"
            :path="[...path, index, 'base']"
            :editor="editor"
            :depth="depth + 1"
          />
          <span v-if="node.base.children.length === 0" class="empty-hint empty-base">底</span>
        </span>
        <span class="power-exp">
          <MathRow
            :row="node.exponent"
            :path="[...path, index, 'exponent']"
            :editor="editor"
            :depth="depth + 1"
          />
          <span v-if="node.exponent.children.length === 0" class="empty-hint empty-exp">指数</span>
        </span>
      </span>

      <!-- 括号 -->
      <span
        v-else
        class="node node-paren"
        :class="{ selected: nodeSelected(index), 'structure-active': isStructureActive(index) }"
        @click.stop="onNodeClick(node, index, $event)"
      >
        <span class="paren-open">(</span>
        <span class="paren-inner">
          <MathRow
            :row="node.children"
            :path="[...path, index, 'children']"
            :editor="editor"
            :depth="depth + 1"
          />
          <span v-if="node.children.children.length === 0" class="empty-hint">空</span>
        </span>
        <span class="paren-close">)</span>
      </span>

      <span
        class="gap"
        :class="gapClass(index + 1)"
        :data-gap-index="index + 1"
        :data-gap-path="JSON.stringify(path)"
        @mousedown="onMouseDown(index + 1, $event)"
        @click="clickGap(index + 1, $event)"
        @dblclick="onDouble(index + 1)"
      ></span>
    </template>
  </span>
</template>

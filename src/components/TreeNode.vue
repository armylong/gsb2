<script setup lang="ts">
import { computed } from 'vue'
import type { TocNode } from '../types'
import { ROOT_ID } from '../types'
import Icon from './Icon.vue'
import {
  activeDoc,
  clearSelection,
  collapseChapter,
  expandChapter,
  keyboardMove,
  setFocused,
  setSelection,
  store,
  toggleChapter,
  togglePageSelection,
  rangeSelection,
} from '../store/doc'
import { findNode, flattenPages } from '../engine/tree'
import {
  dnd,
  handleDrop,
  updateHover,
  beginDrag,
  endDrag,
  type RowHitInfo,
} from '../composables/useDnd'
import { focusRow, queryTreeRows } from '../utils/focus'

defineOptions({ name: 'TreeNode' })

const props = defineProps<{
  node: TocNode
  depth: number
  /** 直接父节点 id；顶层为 ROOT_ID */
  parentId: string
}>()

const doc = computed(() => store.docs[store.activeManualId])

const rowInfo: RowHitInfo = {
  get kind() {
    return props.node.kind
  },
  get nodeId() {
    return props.node.id
  },
  get parentId() {
    return props.parentId
  },
}

const isPage = computed(() => props.node.kind === 'page')
const isChapter = computed(() => props.node.kind === 'chapter')
const isSelected = computed(() => doc.value.selection.includes(props.node.id))
const isFocused = computed(() => doc.value.focusedId === props.node.id)
const isOpen = computed(() => doc.value.expanded.includes(props.node.id))
const isFlashing = computed(() => store.flashIds.includes(props.node.id))
const isBarrierFlashing = computed(
  () => store.blockedNotice?.barrierNodeId === props.node.id,
)

const indicator = computed(() => dnd.indicator)
const topLine = computed(() => {
  const ind = indicator.value
  return Boolean(
    ind && ind.target.type === 'gap' && ind.target.anchorId === props.node.id && ind.target.where === 'before',
  )
})
const bottomLine = computed(() => {
  const ind = indicator.value
  return Boolean(
    ind && ind.target.type === 'gap' && ind.target.anchorId === props.node.id && ind.target.where === 'after',
  )
})
const intoHere = computed(() => {
  const ind = indicator.value
  return Boolean(ind && ind.target.type === 'into' && ind.target.chapterId === props.node.id)
})
const indicatorBlocked = computed(() => Boolean(indicator.value && !indicator.value.valid))

const rowClasses = computed(() => ({
  'tree-row': true,
  'page-row': isPage.value,
  'chapter-row': isChapter.value,
  'is-selected': isSelected.value,
  'is-focused': isFocused.value,
  'is-fixed': Boolean(props.node.fixed),
  'is-drag-source': dnd.active && dnd.ids.includes(props.node.id),
  'row-flash': isFlashing.value,
  'barrier-flash': isBarrierFlashing.value,
  'drop-into': intoHere.value && indicator.value?.valid,
  'drop-into-blocked': intoHere.value && indicatorBlocked.value,
}))

const indentStyle = computed(() => ({ paddingLeft: `${8 + props.depth * 20}px` }))

const fixedKindLabel = computed(() => {
  const k = props.node.fixed?.kind
  if (k === 'opening') return '开篇固定'
  if (k === 'emergency') return '紧急联络固定'
  if (k === 'divider') return '固定分隔页'
  return '固定页'
})

function countLabel(node: TocNode): string {
  let pages = 0
  const walk = (n: TocNode) => {
    if (n.kind === 'page') pages += 1
    n.children?.forEach(walk)
  }
  walk(node)
  return `${pages} 页`
}

function showFixedRule(): void {
  if (!props.node.fixed) return
  store.blockedNotice = {
    code: 'fixed-self',
    rule: props.node.fixed,
    barrierNodeId: props.node.id,
    barrierTitle: props.node.title,
    message: props.node.fixed.description,
    at: Date.now(),
  }
}

/* ---------------------------------- 鼠标 / 拖拽 ---------------------------------- */

function onMouseDown(e: MouseEvent): void {
  if (e.button !== 0) return
  const target = e.target as HTMLElement
  // 点复选框时交给 click 处理多选，避免 mousedown 先把选区清成单页
  if (target.closest('.row-check')) return
  setFocused(props.node.id)
  if (isPage.value && !props.node.fixed && !doc.value.selection.includes(props.node.id)) {
    setSelection([props.node.id])
  }
}

function onClick(e: MouseEvent): void {
  const target = e.target as HTMLElement
  if (target.closest('.row-check')) return

  if (isChapter.value) {
    // 点章标题：把右侧预览切到这一章（折叠 / 展开交给左侧 chevron 与 Enter）
    setFocused(props.node.id)
    store.docs[store.activeManualId].activeChapterId = props.node.id
    return
  }

  if (props.node.fixed) {
    setFocused(props.node.id)
    store.docs[store.activeManualId].activeChapterId =
      props.parentId === ROOT_ID ? null : props.parentId
    return
  }

  setFocused(props.node.id)
  if (e.shiftKey) {
    const anchor = doc.value.focusedId && flattenPages(doc.value.tree).some((p) => p.id === doc.value.focusedId)
      ? doc.value.focusedId
      : props.node.id
    setSelection(rangeSelection(anchor, props.node.id))
  } else {
    setSelection([props.node.id])
  }
  store.docs[store.activeManualId].activeChapterId =
    props.parentId === ROOT_ID ? null : props.parentId
}

function onCheckClick(e: MouseEvent): void {
  e.stopPropagation()
  setFocused(props.node.id)
  if (props.node.fixed) {
    showFixedRule()
    return
  }
  togglePageSelection(props.node.id)
}

function onDragStart(e: DragEvent): void {
  if (!e.dataTransfer) return
  e.dataTransfer.effectAllowed = 'move'
  e.dataTransfer.setData('text/plain', props.node.id)
  beginDrag(props.node.id)
}

function onDragOver(e: DragEvent): void {
  e.preventDefault()
  updateHover(e, e.currentTarget as HTMLElement, rowInfo)
}

function onDrop(e: DragEvent): void {
  handleDrop(e, e.currentTarget as HTMLElement, rowInfo)
}

function onDragEnd(): void {
  endDrag()
}

function toggleExpand(): void {
  toggleChapter(props.node.id)
  setFocused(props.node.id)
}

/* ---------------------------------- 键盘导航 ---------------------------------- */

function visibleRowElements(): HTMLElement[] {
  const container = document.getElementById('toc-tree')
  return container ? queryTreeRows(container) : []
}

function syncActiveChapterForRow(id: string, kind: 'chapter' | 'page'): void {
  const d = activeDoc()
  if (kind === 'chapter') {
    d.activeChapterId = id
    return
  }
  const found = findNode(d.tree, id)
  d.activeChapterId = found?.parent ? found.parent.id : null
}

function moveFocus(dir: -1 | 1, extend: boolean, shift: boolean): void {
  const rows = visibleRowElements()
  const currentEl = document.getElementById(`toc-row-${props.node.id}`)
  let idx = rows.indexOf(currentEl as HTMLElement)
  if (idx < 0) idx = 0
  const next = rows[Math.min(rows.length - 1, Math.max(0, idx + dir))]
  if (!next) return
  const nextId = next.dataset.rowId as string
  const nextKind = next.dataset.kind as 'chapter' | 'page'
  const previousFocus = doc.value.focusedId ?? props.node.id

  setFocused(nextId)
  syncActiveChapterForRow(nextId, nextKind)
  focusRow(nextId)

  if (extend && shift && nextKind === 'page') {
    const anchorIsPage = flattenPages(doc.value.tree).some((p) => p.id === previousFocus)
    const anchor = anchorIsPage ? previousFocus : props.node.id
    setSelection(rangeSelection(anchor, nextId))
  } else if (nextKind === 'page' && !shift) {
    setSelection([nextId])
  }
}

function navigateHorizontal(right: boolean): void {
  const d = activeDoc()
  if (!isChapter.value) {
    if (!right) {
      const found = findNode(d.tree, props.node.id)
      if (found?.parent) {
        setFocused(found.parent.id)
        d.activeChapterId = found.parent.id
        focusRow(found.parent.id)
      }
    }
    return
  }

  if (right) {
    if (!isOpen.value) {
      expandChapter(props.node.id)
      setFocused(props.node.id)
      focusRow(props.node.id)
    } else {
      const first = props.node.children?.[0]
      if (first) {
        setFocused(first.id)
        syncActiveChapterForRow(first.id, first.kind)
        focusRow(first.id)
      }
    }
  } else if (isOpen.value) {
    collapseChapter(props.node.id)
    setFocused(props.node.id)
    focusRow(props.node.id)
  } else {
    const found = findNode(d.tree, props.node.id)
    if (found?.parent) {
      setFocused(found.parent.id)
      d.activeChapterId = found.parent.id
      focusRow(found.parent.id)
    }
  }
}

function onKeyDown(e: KeyboardEvent): void {
  // Alt + ↑/↓：把当前选区（相邻组）或焦点页移动一格，与拖拽等价
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault()
    const dir: -1 | 1 = e.key === 'ArrowUp' ? -1 : 1
    const result = keyboardMove(props.node.id, dir)
    if (result === 'committed') focusRow(props.node.id)
    return
  }

  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault()
    moveFocus(e.key === 'ArrowUp' ? -1 : 1, e.shiftKey, e.shiftKey)
    return
  }

  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault()
    navigateHorizontal(e.key === 'ArrowRight')
    return
  }

  if (e.key === 'Enter') {
    e.preventDefault()
    if (isChapter.value) {
      toggleChapter(props.node.id)
      setFocused(props.node.id)
    } else if (!props.node.fixed) {
      setSelection([props.node.id])
      setFocused(props.node.id)
    }
    return
  }

  if (e.key === ' ') {
    e.preventDefault()
    if (isChapter.value) {
      toggleChapter(props.node.id)
      setFocused(props.node.id)
    } else if (!props.node.fixed) {
      setFocused(props.node.id)
      togglePageSelection(props.node.id)
    } else if (props.node.fixed) {
      showFixedRule()
    }
    return
  }

  if (e.key === 'Escape') {
    e.preventDefault()
    clearSelection()
  }
}
</script>

<template>
  <div
    :id="`toc-row-${node.id}`"
    :data-row-id="node.id"
    :data-kind="node.kind"
    :data-depth="depth"
    :class="rowClasses"
    :style="indentStyle"
    :tabindex="isFocused ? 0 : -1"
    role="treeitem"
    :aria-expanded="isChapter ? isOpen : undefined"
    :aria-selected="isPage ? isSelected : undefined"
    :aria-label="`${node.kind === 'chapter' ? '章' : '页'}：${node.title}`"
    :draggable="isPage && !node.fixed"
    @mousedown="onMouseDown"
    @click="onClick"
    @keydown="onKeyDown"
    @dragstart="onDragStart"
    @dragover="onDragOver"
    @drop="onDrop"
    @dragend="onDragEnd"
  >
    <!-- 上方落点线（插到本行之前） -->
    <div v-if="topLine" class="drop-line drop-line--top" :class="{ 'drop-line--blocked': indicatorBlocked }">
      <span class="drop-line__chip">
        <Icon :name="indicatorBlocked ? 'ban' : 'arrow-right'" :size="12" />
        {{ indicator?.label }}
        <template v-if="indicatorBlocked && indicator?.reason?.rule">· {{ indicator.reason.rule.name }}</template>
      </span>
    </div>

    <!-- 行内容 -->
    <template v-if="isChapter">
      <button
        type="button"
        class="chevron-btn"
        :class="{ 'chevron-open': isOpen }"
        :aria-label="isOpen ? `折叠 ${node.title}` : `展开 ${node.title}`"
        @click.stop="toggleExpand"
      >
        <Icon name="chevron-right" :size="14" :stroke-width="2.2" />
      </button>
      <span class="node-icon chapter-icon"><Icon name="folder" :size="17" /></span>
      <span class="row-title chapter-title" :title="node.title">{{ node.title }}</span>
      <span class="chapter-meta">{{ countLabel(node) }}</span>
      <span v-if="intoHere" class="into-chip" :class="{ 'into-chip--blocked': indicatorBlocked }">
        <Icon :name="indicatorBlocked ? 'ban' : 'layers'" :size="13" />
        {{ indicator?.label }}
      </span>
    </template>

    <template v-else>
      <span
        class="row-check"
        :class="{ 'row-check--on': isSelected, 'row-check--fixed': Boolean(node.fixed) }"
        role="checkbox"
        :aria-checked="isSelected"
        :aria-disabled="Boolean(node.fixed)"
        :title="node.fixed ? `${fixedKindLabel}：${node.fixed?.name ?? ''}` : '选择这一页（可多选相邻页）'"
        @click="onCheckClick"
      >
        <Icon v-if="isSelected" name="check" :size="12" :stroke-width="2.8" />
        <Icon v-else-if="node.fixed" name="lock" :size="11" :stroke-width="2.2" />
      </span>
      <span class="grip-icon" aria-hidden="true"><Icon name="grip" :size="14" /></span>
      <span class="node-icon page-icon"><Icon name="page" :size="15" /></span>
      <span class="row-title page-title" :title="node.title">{{ node.title }}</span>
      <span v-if="node.fixed" class="fixed-badge" :title="node.fixed?.description">
        <Icon name="lock" :size="11" />
        {{ fixedKindLabel }}
      </span>
      <span v-else-if="isSelected" class="selected-tag">已选</span>
      <span v-if="intoHere" class="into-chip" :class="{ 'into-chip--blocked': indicatorBlocked }">
        <Icon :name="indicatorBlocked ? 'ban' : 'layers'" :size="13" />
        {{ indicator?.label }}
      </span>
    </template>

    <!-- 下方落点线（插到本行之后） -->
    <div v-if="bottomLine" class="drop-line drop-line--bottom" :class="{ 'drop-line--blocked': indicatorBlocked }">
      <span class="drop-line__chip">
        <Icon :name="indicatorBlocked ? 'ban' : 'arrow-right'" :size="12" />
        {{ indicator?.label }}
        <template v-if="indicatorBlocked && indicator?.reason?.rule">· {{ indicator.reason.rule.name }}</template>
      </span>
    </div>
  </div>

  <!--
    递归子节点作为「同级行」渲染（组件片段），而不是嵌套在父行 div 内：
    这样所有行在 #toc-tree 里是扁平兄弟节点，避免 flex 横向排列，
    也避免键盘 / 拖拽事件冒泡到祖先行处理器导致重复移动。
    层级关系由 depth 缩进与树数据本身表达；折叠时整棵子树不渲染。
  -->
  <template v-if="isOpen">
    <TreeNode
      v-for="child in node.children ?? []"
      :key="child.id"
      :node="child"
      :depth="depth + 1"
      :parent-id="node.id"
    />
  </template>
</template>

<style scoped>
.tree-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  padding-top: 5px;
  padding-bottom: 5px;
  padding-right: 10px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  border: 1px solid transparent;
  transition: background 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease, opacity 0.12s ease;
}

.tree-row + .tree-row {
  margin-top: 1px;
}

.page-row {
  cursor: grab;
}

.page-row:hover {
  background: var(--panel-2);
  border-color: var(--line);
}

.chapter-row {
  cursor: pointer;
  margin-top: 3px;
  font-weight: 600;
}

.chapter-row:hover {
  background: var(--brand-soft);
  border-color: #cfe0f6;
}

.tree-row.is-focused {
  border-color: var(--brand);
  box-shadow: 0 0 0 2px rgba(31, 95, 168, 0.16);
  background: #f2f7fe;
}

.page-row.is-selected {
  background: var(--move-soft);
  border-color: #d9c8fb;
}

.page-row.is-selected:hover {
  background: #ece2fd;
}

.tree-row.is-drag-source {
  opacity: 0.42;
}

.tree-row.is-fixed {
  cursor: default;
}

.tree-row.is-fixed:hover {
  background: var(--danger-soft);
  border-color: #f3c6c6;
}

/* 复选框 */
.row-check {
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  border: 1.6px solid var(--line-strong);
  background: var(--panel);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  transition: all 0.12s ease;
}

.row-check:hover {
  border-color: var(--move);
}

.row-check--on {
  background: var(--move);
  border-color: var(--move);
}

.row-check--fixed {
  background: var(--danger-soft);
  border-color: #e8b4b4;
  color: var(--danger);
}

.grip-icon {
  flex: none;
  color: #c2bba8;
  display: inline-flex;
  margin-left: -2px;
}

.page-row:hover .grip-icon {
  color: var(--ink-faint);
}

.node-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.chapter-icon {
  color: var(--brand);
}

.page-icon {
  color: var(--ink-faint);
}

.row-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
}

.chapter-title {
  font-size: 14px;
  color: var(--ink);
  letter-spacing: 0.01em;
}

.page-title {
  color: var(--ink--soft);
  font-weight: 450;
}

.page-row.is-selected .page-title {
  color: #5b21b6;
  font-weight: 600;
}

.chevron-btn {
  flex: none;
  width: 20px;
  height: 22px;
  padding: 0;
  border: none;
  background: transparent;
  border-radius: 5px;
  color: var(--ink-faint);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.16s ease, background 0.12s ease, color 0.12s ease;
}

.chevron-btn:hover {
  background: rgba(31, 95, 168, 0.12);
  color: var(--brand);
}

.chevron-btn :deep(svg) {
  transition: transform 0.16s ease;
}

.chevron-open :deep(svg) {
  transform: rotate(90deg);
}

.chapter-meta {
  flex: none;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--ink-faint);
  background: var(--bg-grid);
  border-radius: 999px;
  padding: 2px 8px;
  white-space: nowrap;
}

.fixed-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  font-weight: 600;
  color: var(--danger-deep);
  background: var(--danger-soft);
  border: 1px solid #f3c9c9;
  border-radius: 999px;
  padding: 1px 7px;
  white-space: nowrap;
}

.selected-tag {
  flex: none;
  font-size: 11px;
  font-weight: 700;
  color: var(--move);
  background: var(--move-soft);
  border-radius: 999px;
  padding: 1px 7px;
}

/* 落点线 */
.drop-line {
  position: absolute;
  left: 8px;
  right: 8px;
  height: 3px;
  border-radius: 3px;
  background: var(--brand);
  box-shadow: 0 0 0 1px rgba(31, 95, 168, 0.25);
  z-index: 6;
  pointer-events: none;
}

.drop-line--top {
  top: -2px;
}

.drop-line--bottom {
  bottom: -2px;
}

.drop-line--blocked {
  background: var(--danger);
  box-shadow: 0 0 0 1px rgba(220, 38, 38, 0.3);
}

.drop-line__chip {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 70%;
  background: var(--brand);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: var(--shadow-sm);
}

.drop-line--blocked .drop-line__chip {
  background: var(--danger);
}

/* 放入章内的整行高亮 */
.drop-into {
  background: var(--ok-soft) !important;
  border-color: #9ad3b2 !important;
  box-shadow: inset 0 0 0 2px var(--ok);
}

.drop-into-blocked {
  background: var(--danger-soft) !important;
  border-color: #f0a8a8 !important;
  box-shadow: inset 0 0 0 2px var(--danger);
}

.into-chip {
  position: absolute;
  right: 10px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  background: var(--ok);
  color: #fff;
  font-size: 11.5px;
  font-weight: 700;
  padding: 4px 10px;
  border-radius: 999px;
  box-shadow: var(--shadow-md);
  pointer-events: none;
  z-index: 7;
  max-width: 62%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.into-chip--blocked {
  background: var(--danger);
}
</style>

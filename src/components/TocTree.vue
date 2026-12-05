<script setup lang="ts">
import { computed, onMounted, watch } from 'vue'
import type { TocNode } from '../types'
import { ROOT_ID } from '../types'
import Icon from './Icon.vue'
import TreeNode from './TreeNode.vue'
import { dismissBlockedNotice, store } from '../store/doc'
import { dnd } from '../composables/useDnd'
import { flattenRows } from '../engine/tree'
import { focusRow } from '../utils/focus'

const doc = computed(() => store.docs[store.activeManualId])

const allRows = computed(() => flattenRows(doc.value.tree, doc.value.expanded))
const pageCount = computed(() => allRows.value.filter((r) => r.kind === 'page').length)
const chapterCount = computed(
  () => collectChapterIds(doc.value.tree).length,
)

function collectChapterIds(nodes: TocNode[], acc: string[] = []): string[] {
  for (const n of nodes) {
    if (n.kind === 'chapter') {
      acc.push(n.id)
      if (n.children) collectChapterIds(n.children, acc)
    }
  }
  return acc
}

function expandAll(): void {
  doc.value.expanded = collectChapterIds(doc.value.tree)
}

function collapseAll(): void {
  doc.value.expanded = []
}

/* 保证始终有一个可 Tab 聚焦的行（roving tabindex） */
function ensureFocusable(): void {
  const visible = flattenRows(doc.value.tree, doc.value.expanded)
  const ids = new Set(visible.map((r) => r.key))
  if (!doc.value.focusedId || !ids.has(doc.value.focusedId)) {
    const first = visible[0]
    if (first) doc.value.focusedId = first.key
  }
}

onMounted(ensureFocusable)
watch(
  () => [store.activeManualId, doc.value.expanded.join('|'), doc.value.tree],
  () => ensureFocusable(),
)

function onContainerDragLeave(e: DragEvent): void {
  const el = e.currentTarget as HTMLElement
  const related = e.relatedTarget as Node | null
  if (!related || !el.contains(related)) {
    dnd.indicator = null
  }
}

function locateBlockedBar(): void {
  const b = store.blockedNotice
  if (b?.barrierNodeId) focusRow(b.barrierNodeId)
}
</script>

<template>
  <section class="toc-card card">
    <header class="pane-head">
      <div class="pane-title">
        <span class="title-mark"><Icon name="book" :size="17" /></span>
        <div class="title-text">
          <h2>目录结构</h2>
          <p>{{ chapterCount }} 个章 · {{ pageCount }} 张页 · 可折叠 / 可拖动</p>
        </div>
      </div>
      <div class="head-actions">
        <button type="button" class="mini-btn" @click="expandAll">全部展开</button>
        <button type="button" class="mini-btn" @click="collapseAll">全部折叠</button>
      </div>
    </header>

    <!-- 拖拽中的落点状态条：把悬停落点与规则预检结果讲清楚 -->
    <div
      v-if="dnd.active && dnd.indicator"
      class="drag-status"
      :class="dnd.indicator.valid ? 'drag-status--ok' : 'drag-status--blocked'"
      aria-live="polite"
    >
      <Icon :name="dnd.indicator.valid ? 'arrow-right' : 'ban'" :size="14" />
      <span class="drag-status__label">
        {{ dnd.indicator.valid ? '松开即可移动：' : '禁止落点：' }}
        <strong>{{ dnd.indicator.label }}</strong>
        <template v-if="!dnd.indicator.valid && dnd.indicator.reason?.rule">
          （{{ dnd.indicator.reason.rule.name }}）
        </template>
      </span>
      <span class="drag-status__count">拖动 {{ dnd.ids.length }} 页</span>
    </div>

    <div
      id="toc-tree"
      class="toc-scroll scroll-area"
      @dragleave="onContainerDragLeave"
    >
      <TreeNode
        v-for="node in doc.tree"
        :key="node.id"
        :node="node"
        :depth="0"
        :parent-id="ROOT_ID"
      />
      <div v-if="doc.tree.length === 0" class="toc-empty">
        <Icon name="book" :size="28" />
        <p>这份手册还没有目录内容</p>
      </div>
    </div>

    <!-- 规则拦截条：保留选区，明确指出是哪条规则 -->
    <div v-if="store.blockedNotice" class="blocked-bar" role="alert">
      <span class="blocked-bar__icon"><Icon name="alert" :size="18" /></span>
      <div class="blocked-bar__body">
        <p class="blocked-bar__title">
          {{ store.blockedNotice.rule?.name ?? '移动被阻止' }}
          <span class="blocked-bar__target">《{{ store.blockedNotice.barrierTitle }}》</span>
        </p>
        <p class="blocked-bar__msg">{{ store.blockedNotice.message }}</p>
        <div class="blocked-bar__actions">
          <button type="button" class="link-btn" @click="locateBlockedBar">在目录中定位该固定页</button>
          <span class="blocked-bar__keep">选区与勾选已保留</span>
        </div>
      </div>
      <button
        type="button"
        class="blocked-bar__close"
        aria-label="关闭提示"
        @click="dismissBlockedNotice"
      >
        <Icon name="close" :size="14" />
      </button>
    </div>

    <footer class="toc-hint">
      <span><Icon name="grip" :size="13" /> 拖动页行；章行中部=放入章内，上下缘=章间</span>
      <span><Icon name="keyboard" :size="14" /> Alt + ↑/↓ 移动，Shift + 点击连选</span>
    </footer>
  </section>
</template>

<style scoped>
.card {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  box-shadow: var(--shadow-sm);
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.toc-card {
  height: 100%;
}

.pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 14px 10px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, var(--panel) 0%, var(--panel-2) 100%);
}

.pane-title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.title-mark {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--brand-soft);
  color: var(--brand);
  flex: none;
}

.title-text h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
}

.title-text p {
  margin: 1px 0 0;
  font-size: 12px;
  color: var(--ink-faint);
  white-space: nowrap;
}

.head-actions {
  display: flex;
  gap: 6px;
  flex: none;
}

.mini-btn {
  border: 1px solid var(--line-strong);
  background: var(--panel);
  border-radius: 7px;
  padding: 4px 9px;
  font-size: 12px;
  color: var(--ink-soft);
  cursor: pointer;
  transition: all 0.12s ease;
}

.mini-btn:hover {
  border-color: var(--brand);
  color: var(--brand);
  background: var(--brand-soft);
}

.drag-status {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 12px 0;
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 12.5px;
  border: 1px solid transparent;
  animation: toast-in 0.15s ease-out;
}

.drag-status--ok {
  background: var(--brand-soft);
  border-color: #cfe0f6;
  color: var(--brand-deep);
}

.drag-status--blocked {
  background: var(--danger-soft);
  border-color: #f3c9c9;
  color: var(--danger-deep);
}

.drag-status__label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.drag-status__count {
  flex: none;
  font-weight: 700;
  font-size: 11.5px;
  opacity: 0.75;
}

.toc-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 8px 10px 10px;
}

.toc-empty {
  text-align: center;
  color: var(--ink-faint);
  padding: 48px 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.blocked-bar {
  position: relative;
  margin: 0 12px 8px;
  padding: 10px 34px 10px 12px;
  border-radius: 10px;
  background: var(--danger-soft);
  border: 1px solid #f0b4b4;
  display: flex;
  gap: 10px;
  animation: toast-in 0.18s ease-out;
}

.blocked-bar__icon {
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--danger);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.blocked-bar__body {
  min-width: 0;
}

.blocked-bar__title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: var(--danger-deep);
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: baseline;
}

.blocked-bar__target {
  font-weight: 600;
  color: var(--danger);
}

.blocked-bar__msg {
  margin: 3px 0 6px;
  font-size: 12.5px;
  color: #7f1d1d;
  line-height: 1.5;
}

.blocked-bar__actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.link-btn {
  border: none;
  background: none;
  padding: 0;
  color: var(--danger-deep);
  font-size: 12px;
  font-weight: 700;
  text-decoration: underline;
  text-underline-offset: 3px;
  cursor: pointer;
}

.blocked-bar__keep {
  font-size: 11.5px;
  color: var(--danger);
  background: rgba(255, 255, 255, 0.6);
  border-radius: 999px;
  padding: 1px 8px;
}

.blocked-bar__close {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--danger-deep);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.blocked-bar__close:hover {
  background: rgba(220, 38, 38, 0.12);
}

.toc-hint {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  padding: 8px 14px 10px;
  border-top: 1px solid var(--line);
  background: var(--panel-2);
  font-size: 11.5px;
  color: var(--ink-faint);
}

.toc-hint span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
</style>

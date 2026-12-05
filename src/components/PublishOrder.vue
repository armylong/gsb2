<script setup lang="ts">
import { computed, ref } from 'vue'
import type { DiffRow } from '../types'
import type { PageEntry } from '../engine/tree'
import Icon from './Icon.vue'
import { currentEntry, expandChapter, openCompare, setFocused, store } from '../store/doc'
import {
  compareTrees,
  findNode,
  findPath,
  flattenScopePages,
} from '../engine/tree'
import { focusRow } from '../utils/focus'

const scopeMode = ref<'chapter' | 'manual'>('chapter')

const doc = computed(() => store.docs[store.activeManualId])

const scopeChapterId = computed<string | null>(() => {
  if (scopeMode.value === 'manual') return null
  const id = doc.value.activeChapterId
  if (id && findNode(doc.value.tree, id)?.node.kind === 'chapter') return id
  return null
})

const scopePages = computed<PageEntry[]>(() =>
  flattenScopePages(doc.value.tree, scopeChapterId.value),
)

const breadcrumb = computed(() => {
  const id = scopeChapterId.value
  if (!id) return [] as { id: string; title: string }[]
  return (findPath(doc.value.tree, id) ?? [])
    .filter((n) => n.kind === 'chapter')
    .map((n) => ({ id: n.id, title: n.title }))
})

const scopeTitle = computed(() =>
  scopeChapterId.value ? breadcrumb.value[breadcrumb.value.length - 1]?.title ?? '当前章' : '整本手册',
)

/** 最近一组调整的精确前后对比（移动页 vs 仅改号页） */
const groupDiff = computed<Map<string, DiffRow>>(() => {
  const entry = currentEntry()
  if (!entry) return new Map()
  const rows = compareTrees(entry.before.tree, entry.after.tree, entry.movedIds)
  return new Map(rows.map((r) => [r.id, r]))
})

const groupStats = computed(() => {
  let moved = 0
  let renumbered = 0
  for (const row of groupDiff.value.values()) {
    if (row.status === 'moved') moved += 1
    else if (row.status === 'renumbered') renumbered += 1
  }
  return { moved, renumbered }
})

function diffFor(id: string): DiffRow | undefined {
  return groupDiff.value.get(id)
}

/** 章级范围里，去掉当前章自身后的子路径（子章 / 孙章） */
function localPath(p: PageEntry): string {
  const path = scopeChapterId.value
    ? p.chapterPath.filter((c) => c.id !== scopeChapterId.value)
    : p.chapterPath
  return path.map((c) => c.title).join(' / ')
}

function fixedKindLabel(kind?: string): string {
  if (kind === 'opening') return '开篇固定'
  if (kind === 'emergency') return '紧急联络'
  if (kind === 'divider') return '分隔页'
  return '固定页'
}

/** 点击右侧行：在左侧目录里展开祖先链并把焦点送过去 */
function locateInToc(id: string): void {
  const path = findPath(doc.value.tree, id)
  if (path) {
    for (const n of path) {
      if (n.kind === 'chapter') expandChapter(n.id)
    }
  }
  setFocused(id)
  focusRow(id)
}

function jumpCrumb(id: string): void {
  doc.value.activeChapterId = id
}
</script>

<template>
  <section class="preview-card card">
    <header class="pane-head">
      <div class="pane-title">
        <span class="title-mark mark-preview"><Icon name="columns" :size="17" /></span>
        <div class="title-text">
          <h2>发布顺序预览</h2>
          <p>下一次发布时「{{ scopeTitle }}」会读到的顺序，随调整实时更新</p>
        </div>
      </div>
      <div class="seg" role="group" aria-label="预览范围">
        <button type="button" :class="{ active: scopeMode === 'chapter' }" @click="scopeMode = 'chapter'">
          当前章
        </button>
        <button type="button" :class="{ active: scopeMode === 'manual' }" @click="scopeMode = 'manual'">
          全书
        </button>
      </div>
    </header>

    <div class="crumb-bar">
      <template v-if="breadcrumb.length > 0">
        <button
          v-for="(c, i) in breadcrumb"
          :key="c.id"
          type="button"
          class="crumb"
          :class="{ 'crumb--current': i === breadcrumb.length - 1 }"
          :disabled="i === breadcrumb.length - 1"
          @click="jumpCrumb(c.id)"
        >
          <Icon v-if="i === 0" name="book" :size="12" />
          {{ c.title }}
          <Icon v-if="i < breadcrumb.length - 1" name="chevron-right" :size="11" />
        </button>
      </template>
      <span v-else class="crumb-hint">
        <Icon name="info" :size="13" />
        尚未指定当前章，暂示全书顺序；点击左侧任意章标题可切换范围
      </span>
    </div>

    <div v-if="groupStats.moved > 0 || groupStats.renumbered > 0" class="change-strip">
      <span class="strip-item strip-move">
        <Icon name="layers" :size="13" />
        真正移动 {{ groupStats.moved }} 页
      </span>
      <span class="strip-item strip-renum">
        <Icon name="clock" :size="13" />
        仅改号 {{ groupStats.renumbered }} 页
      </span>
      <button type="button" class="compare-link" @click="openCompare()">
        查看前后对比 <Icon name="arrow-right" :size="13" />
      </button>
    </div>

    <div class="preview-scroll scroll-area">
      <ol v-if="scopePages.length > 0" class="order-list">
        <li
          v-for="(p, i) in scopePages"
          :key="p.id"
          class="order-row"
          :class="{
            'order-row--moved': diffFor(p.id)?.status === 'moved',
            'order-row--renum': diffFor(p.id)?.status === 'renumbered',
            'order-row--flash': store.flashIds.includes(p.id),
            'order-row--fixed': Boolean(p.node.fixed),
          }"
          @click="locateInToc(p.id)"
        >
          <span
            class="order-no"
            :class="{
              'order-no--moved': diffFor(p.id)?.status === 'moved',
              'order-no--fixed': Boolean(p.node.fixed),
            }"
          >
            {{ i + 1 }}
          </span>
          <div class="order-main">
            <div class="order-title-line">
              <span class="order-title">{{ p.title }}</span>
              <span v-if="p.node.fixed" class="fixed-badge" :title="p.node.fixed.description">
                <Icon name="lock" :size="11" />
                {{ fixedKindLabel(p.node.fixed.kind) }}
              </span>
            </div>
            <div v-if="localPath(p) || p.node.summary" class="order-meta">
              <span v-if="localPath(p)" class="order-path">
                <Icon name="folder" :size="11" />{{ localPath(p) }}
              </span>
              <span v-if="p.node.summary" class="order-summary">{{ p.node.summary }}</span>
            </div>
            <div v-if="diffFor(p.id)" class="order-chips">
              <span
                v-if="diffFor(p.id)?.status === 'moved'"
                class="chip chip-move"
                :title="diffFor(p.id)?.note"
              >
                <Icon name="layers" :size="11" />
                移动 · 全书序号 {{ diffFor(p.id)?.oldNo }} → {{ diffFor(p.id)?.newNo }}
              </span>
              <span
                v-else-if="diffFor(p.id)?.status === 'renumbered'"
                class="chip chip-renum"
                :title="diffFor(p.id)?.note"
              >
                仅改号 · {{ diffFor(p.id)?.oldNo }} → {{ diffFor(p.id)?.newNo }}
              </span>
            </div>
          </div>
          <span class="locate-hint" title="在左侧目录中定位">
            <Icon name="target" :size="15" />
          </span>
        </li>
      </ol>
      <div v-else class="preview-empty">
        <Icon name="page" :size="30" />
        <p>这一章下一次发布时没有页面</p>
        <span>可以把左侧的页拖进本章，或用键盘移动过来</span>
      </div>
    </div>

    <footer class="preview-foot">
      <span class="legend"><i class="dot dot-move"></i>真正移动的页</span>
      <span class="legend"><i class="dot dot-renum"></i>仅因插入改号的页</span>
      <span class="legend"><Icon name="lock" :size="12" />规则固定页</span>
      <span class="foot-save">
        <Icon name="clock" :size="12" />
        {{ store.savedAt[store.activeManualId] ? `上次保存 ${new Date(store.savedAt[store.activeManualId]!).toLocaleTimeString('zh-CN', { hour12: false })}` : '尚未保存为基线' }}
      </span>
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

.preview-card {
  height: 100%;
}

.pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 16px 10px;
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
  flex: none;
}

.mark-preview {
  background: var(--move-soft);
  color: var(--move);
}

.title-text {
  min-width: 0;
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
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.seg {
  flex: none;
  display: inline-flex;
  background: var(--bg-grid);
  border: 1px solid var(--line);
  border-radius: 9px;
  padding: 3px;
  gap: 2px;
}

.seg button {
  border: none;
  background: transparent;
  border-radius: 6px;
  padding: 5px 12px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink-soft);
  cursor: pointer;
  transition: all 0.12s ease;
}

.seg button.active {
  background: var(--panel);
  color: var(--brand-deep);
  box-shadow: var(--shadow-sm);
}

.crumb-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  padding: 8px 16px 4px;
  min-height: 34px;
}

.crumb {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: none;
  background: transparent;
  padding: 3px 6px;
  border-radius: 6px;
  font-size: 12.5px;
  color: var(--brand);
  cursor: pointer;
}

.crumb:hover:not(:disabled) {
  background: var(--brand-soft);
}

.crumb--current {
  color: var(--ink);
  font-weight: 700;
  cursor: default;
}

.crumb-hint {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--ink-faint);
}

.change-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 4px 16px 8px;
  padding: 7px 10px;
  border-radius: 9px;
  background: var(--panel-2);
  border: 1px dashed var(--line-strong);
}

.strip-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 700;
  padding: 2px 9px;
  border-radius: 999px;
}

.strip-move {
  color: var(--move);
  background: var(--move-soft);
}

.strip-renum {
  color: var(--ink-soft);
  background: var(--bg-grid);
}

.compare-link {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: none;
  color: var(--brand);
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
}

.compare-link:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.preview-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 16px 12px;
}

.order-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.order-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel);
  cursor: pointer;
  transition: border-color 0.12s ease, background 0.12s ease, box-shadow 0.12s ease;
}

.order-row:hover {
  border-color: var(--line-strong);
  background: var(--panel-2);
  box-shadow: var(--shadow-sm);
}

.order-row--moved {
  border-color: #d9c8fb;
  background: linear-gradient(90deg, var(--move-soft) 0%, var(--panel) 55%);
}

.order-row--renum {
  border-style: dashed;
}

.order-row--fixed {
  background: linear-gradient(90deg, var(--danger-soft) 0%, var(--panel) 60%);
  border-color: #f0d2d2;
}

.order-row--flash {
  animation: row-flash 1.1s ease-out 2;
}

.order-no {
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 700;
  background: var(--bg-grid);
  color: var(--ink-soft);
  margin-top: 2px;
}

.order-no--moved {
  background: var(--move);
  color: #fff;
}

.order-no--fixed {
  background: var(--danger);
  color: #fff;
}

.order-main {
  flex: 1;
  min-width: 0;
}

.order-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.order-title {
  font-size: 14px;
  font-weight: 650;
  color: var(--ink);
}

.order-row--moved .order-title {
  color: #5b21b6;
}

.fixed-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  font-weight: 700;
  color: var(--danger-deep);
  background: var(--danger-soft);
  border: 1px solid #f3c9c9;
  border-radius: 999px;
  padding: 1px 7px;
}

.order-meta {
  margin-top: 3px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.order-path {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--brand);
  background: var(--brand-soft);
  border-radius: 6px;
  padding: 1px 7px;
}

.order-summary {
  font-size: 12px;
  color: var(--ink-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.order-chips {
  margin-top: 6px;
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  font-weight: 700;
  border-radius: 999px;
  padding: 2px 9px;
}

.chip-move {
  color: var(--move);
  background: var(--move-soft);
  border: 1px solid #ddccfb;
}

.chip-renum {
  color: var(--ink-soft);
  background: var(--bg-grid);
  border: 1px dashed var(--line-strong);
}

.locate-hint {
  flex: none;
  align-self: center;
  color: var(--line-strong);
  opacity: 0;
  transition: opacity 0.12s ease, color 0.12s ease;
}

.order-row:hover .locate-hint {
  opacity: 1;
  color: var(--brand);
}

.preview-empty {
  text-align: center;
  color: var(--ink-faint);
  padding: 56px 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.preview-empty p {
  margin: 6px 0 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--ink-soft);
}

.preview-empty span {
  font-size: 12.5px;
}

.preview-foot {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 9px 16px;
  border-top: 1px solid var(--line);
  background: var(--panel-2);
  font-size: 11.5px;
  color: var(--ink-faint);
}

.legend {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.dot {
  width: 9px;
  height: 9px;
  border-radius: 3px;
  display: inline-block;
}

.dot-move {
  background: var(--move);
}

.dot-renum {
  background: var(--line-strong);
}

.foot-save {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
</style>

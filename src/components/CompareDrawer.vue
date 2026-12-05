<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { DiffRow, HistoryEntry } from '../types'
import Icon from './Icon.vue'
import {
  closeCompare,
  findEntry,
  redo,
  store,
  undo,
} from '../store/doc'
import { compareTrees, expandedChanges } from '../engine/tree'

type Mode = 'group' | 'baseline'
const mode = ref<Mode>('group')

watch(
  () => store.compareOpen,
  (open) => {
    if (open && store.compareEntryId !== null) mode.value = 'group'
  },
)

watch(
  () => store.compareEntryId,
  (id) => {
    if (store.compareOpen && id !== null) mode.value = 'group'
  },
)

const session = computed(() => store.sessions[store.activeManualId])

/** 抽屉里可选的调整组：最近应用的在前；已撤销（在 future）的标注出来 */
const groups = computed<{ entry: HistoryEntry; state: 'applied' | 'undone' }[]>(() => {
  const s = session.value
  const applied = [...s.past].reverse().map((entry) => ({ entry, state: 'applied' as const }))
  const undone = [...s.future].reverse().map((entry) => ({ entry, state: 'undone' as const }))
  return [...applied, ...undone]
})

const selectedEntry = computed<HistoryEntry | null>(() => {
  const byId = findEntry(store.compareEntryId)
  if (byId) return byId
  const s = session.value
  return s.past[s.past.length - 1] ?? s.future[s.future.length - 1] ?? null
})

const groupRows = computed<DiffRow[]>(() => {
  const e = selectedEntry.value
  if (!e) return []
  return compareTrees(e.before.tree, e.after.tree, e.movedIds)
})

const groupExpandedChanges = computed(() => {
  const e = selectedEntry.value
  if (!e) return []
  return expandedChanges(e.before, e.after)
})

const baselineRows = computed<DiffRow[]>(() => {
  const base = store.baselines[store.activeManualId]
  const doc = store.docs[store.activeManualId]
  if (!base || !doc) return []
  return compareTrees(base, doc.tree)
})

const rows = computed<DiffRow[]>(() => (mode.value === 'group' ? groupRows.value : baselineRows.value))

const stats = computed(() => {
  let moved = 0
  let renumbered = 0
  for (const r of rows.value) {
    if (r.status === 'moved') moved += 1
    else if (r.status === 'renumbered') renumbered += 1
  }
  return { moved, renumbered }
})

function selectGroup(id: number): void {
  store.compareEntryId = id
  mode.value = 'group'
}

function timeText(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function statusLabel(r: DiffRow): string {
  switch (r.status) {
    case 'moved':
      return '真正移动'
    case 'renumbered':
      return '仅改号'
    case 'added':
      return '新增'
    case 'removed':
      return '移除'
    default:
      return '未变'
  }
}
</script>

<template>
  <Teleport to="body">
    <div v-if="store.compareOpen" class="drawer-overlay overlay-enter" @click="closeCompare">
      <aside
        class="compare-drawer drawer-enter"
        role="dialog"
        aria-modal="true"
        aria-label="前后对比"
        @click.stop
      >
        <header class="drawer-head">
          <div class="drawer-title">
            <span class="title-mark"><Icon name="columns" :size="18" /></span>
            <div>
              <h2>前后对比</h2>
              <p>真正移动的页单独标记；只因前面插内容而改号的页保留序号变化、不算移动</p>
            </div>
          </div>
          <button type="button" class="icon-btn" aria-label="关闭对比" @click="closeCompare">
            <Icon name="close" :size="18" />
          </button>
        </header>

        <div class="mode-tabs">
          <button
            type="button"
            :class="{ active: mode === 'group' }"
            @click="mode = 'group'"
          >
            调整组（{{ groups.length }}）
          </button>
          <button
            type="button"
            :class="{ active: mode === 'baseline' }"
            @click="mode = 'baseline'"
          >
            对上次保存基线
          </button>
        </div>

        <div v-if="mode === 'group'" class="group-selector scroll-area">
          <button
            v-for="g in groups"
            :key="g.entry.id"
            type="button"
            class="group-item"
            :class="{
              active: selectedEntry?.id === g.entry.id,
              undone: g.state === 'undone',
            }"
            @click="selectGroup(g.entry.id)"
          >
            <span class="group-item__main">
              <span class="group-item__label">{{ g.entry.label }}</span>
              <span class="group-item__meta">
                {{ timeText(g.entry.at) }} · 移动 {{ g.entry.movedIds.length }} 页
              </span>
            </span>
            <span class="group-state" :class="g.state">
              {{ g.state === 'applied' ? '已应用' : '已撤销' }}
            </span>
          </button>
          <p v-if="groups.length === 0" class="group-empty">
            还没有调整记录。先在左侧拖动一页，或用 Alt + ↑/↓ 移动试试。
          </p>
        </div>

        <div class="drawer-body scroll-area">
          <!-- 展开状态核对 -->
          <div v-if="mode === 'group' && groupExpandedChanges.length > 0" class="expand-check">
            <p class="expand-check__title">
              <Icon name="layers" :size="14" />
              本组同时核对展开状态（{{ groupExpandedChanges.length }} 处）
            </p>
            <div class="expand-chips">
              <span v-for="c in groupExpandedChanges" :key="c.id" class="expand-chip" :class="c.isOpen ? 'is-open' : 'is-closed'">
                {{ c.title }}：{{ c.wasOpen ? '展开' : '折叠' }} → {{ c.isOpen ? '展开' : '折叠' }}
              </span>
            </div>
          </div>

          <div v-if="mode === 'baseline'" class="baseline-note">
            <Icon name="save" :size="15" />
            <span>
              与最近一次「保存到本地」的目录对比{{ store.savedAt[store.activeManualId] ? `（保存于 ${timeText(store.savedAt[store.activeManualId]!)}）` : '（当前为内置初始基线）' }}。
            </span>
          </div>

          <div class="stats-row">
            <span class="stat stat-move"><Icon name="layers" :size="14" />真正移动 {{ stats.moved }}</span>
            <span class="stat stat-renum"><Icon name="clock" :size="14" />仅改号 {{ stats.renumbered }}</span>
          </div>

          <ul class="diff-list">
            <li
              v-for="r in rows"
              :key="r.id"
              class="diff-row"
              :class="`diff-row--${r.status}`"
            >
              <span class="diff-no">
                <template v-if="r.newNo !== null">{{ r.newNo }}</template>
                <template v-else>—</template>
              </span>
              <div class="diff-main">
                <div class="diff-title-line">
                  <span class="diff-title">{{ r.title }}</span>
                  <span class="diff-badge" :class="`badge--${r.status}`">{{ statusLabel(r) }}</span>
                </div>
                <p v-if="r.note" class="diff-note">{{ r.note }}</p>
                <div class="diff-nos">
                  <span class="no-pill" v-if="r.oldNo !== null">前 {{ r.oldNo }}</span>
                  <Icon name="arrow-right" :size="12" />
                  <span class="no-pill no-pill--new" v-if="r.newNo !== null">后 {{ r.newNo }}</span>
                </div>
              </div>
            </li>
          </ul>
          <p v-if="rows.length === 0" class="diff-empty">没有可对比的页面。</p>
        </div>

        <footer class="drawer-foot">
          <button type="button" class="btn btn-ghost" :disabled="session.past.length === 0" @click="undo()">
            <Icon name="undo" :size="15" /> 撤销一组
          </button>
          <button type="button" class="btn btn-ghost" :disabled="session.future.length === 0" @click="redo()">
            <Icon name="redo" :size="15" /> 重做
          </button>
          <button type="button" class="btn btn-primary" @click="closeCompare">完成</button>
        </footer>
      </aside>
    </div>
  </Teleport>
</template>

<style scoped>
.drawer-overlay {
  position: fixed;
  inset: 0;
  background: rgba(24, 28, 36, 0.42);
  z-index: 60;
  display: flex;
  justify-content: flex-end;
}

.compare-drawer {
  width: min(620px, 94vw);
  height: 100%;
  background: var(--bg);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--line);
}

.drawer-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 18px 20px 14px;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
}

.drawer-title {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.title-mark {
  width: 38px;
  height: 38px;
  border-radius: 11px;
  background: var(--move-soft);
  color: var(--move);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.drawer-head h2 {
  margin: 0;
  font-size: 17px;
}

.drawer-head p {
  margin: 3px 0 0;
  font-size: 12.5px;
  color: var(--ink-faint);
  max-width: 440px;
}

.icon-btn {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--panel);
  color: var(--ink-soft);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.icon-btn:hover {
  background: var(--bg-grid);
}

.mode-tabs {
  display: flex;
  gap: 4px;
  padding: 10px 20px 0;
  background: var(--panel);
}

.mode-tabs button {
  border: 1px solid var(--line);
  border-bottom: none;
  background: var(--panel-2);
  border-radius: 9px 9px 0 0;
  padding: 8px 16px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-soft);
  cursor: pointer;
}

.mode-tabs button.active {
  background: var(--bg);
  color: var(--brand-deep);
  box-shadow: 0 -2px 0 var(--brand) inset;
}

.group-selector {
  max-height: 168px;
  overflow-y: auto;
  padding: 10px 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
}

.group-item {
  display: flex;
  align-items: center;
  gap: 10px;
  text-align: left;
  border: 1px solid var(--line);
  background: var(--panel-2);
  border-radius: 9px;
  padding: 8px 12px;
  cursor: pointer;
  transition: all 0.12s ease;
}

.group-item:hover {
  border-color: var(--line-strong);
}

.group-item.active {
  border-color: var(--brand);
  background: var(--brand-soft);
  box-shadow: 0 0 0 1px var(--brand);
}

.group-item.undone {
  opacity: 0.72;
}

.group-item__main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.group-item__label {
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.group-item__meta {
  font-size: 11.5px;
  color: var(--ink-faint);
}

.group-state {
  flex: none;
  font-size: 11px;
  font-weight: 700;
  border-radius: 999px;
  padding: 2px 9px;
}

.group-state.applied {
  color: var(--ok);
  background: var(--ok-soft);
}

.group-state.undone {
  color: var(--ink-faint);
  background: var(--bg-grid);
}

.group-empty {
  margin: 8px 0;
  font-size: 12.5px;
  color: var(--ink-faint);
  text-align: center;
}

.drawer-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px 24px;
}

.expand-check,
.baseline-note {
  border-radius: 10px;
  padding: 10px 12px;
  margin-bottom: 12px;
  font-size: 12.5px;
}

.expand-check {
  background: var(--brand-soft);
  border: 1px solid #cfe0f6;
}

.expand-check__title {
  margin: 0 0 8px;
  font-weight: 700;
  color: var(--brand-deep);
  display: flex;
  align-items: center;
  gap: 6px;
}

.expand-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.expand-chip {
  font-size: 11.5px;
  border-radius: 999px;
  padding: 2px 10px;
  background: var(--panel);
  border: 1px solid var(--line);
  color: var(--ink-soft);
}

.expand-chip.is-open {
  color: var(--ok);
  border-color: #aed8c0;
  background: var(--ok-soft);
}

.expand-chip.is-closed {
  color: var(--ink-faint);
}

.baseline-note {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--accent-soft);
  border: 1px solid #f2d9b8;
  color: var(--accent-deep);
}

.stats-row {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.stat {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 700;
  border-radius: 999px;
  padding: 4px 12px;
}

.stat-move {
  color: var(--move);
  background: var(--move-soft);
}

.stat-renum {
  color: var(--ink-soft);
  background: var(--bg-grid);
}

.diff-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.diff-row {
  display: flex;
  gap: 12px;
  padding: 11px 13px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel);
}

.diff-row--moved {
  border-color: #d9c8fb;
  background: linear-gradient(90deg, var(--move-soft) 0%, var(--panel) 60%);
}

.diff-row--renumbered {
  border-style: dashed;
}

.diff-row--removed {
  opacity: 0.65;
}

.diff-no {
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: var(--bg-grid);
  color: var(--ink-soft);
  font-family: var(--font-mono);
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.diff-row--moved .diff-no {
  background: var(--move);
  color: #fff;
}

.diff-main {
  flex: 1;
  min-width: 0;
}

.diff-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.diff-title {
  font-size: 14px;
  font-weight: 650;
}

.diff-row--moved .diff-title {
  color: #5b21b6;
}

.diff-badge {
  font-size: 11px;
  font-weight: 700;
  border-radius: 999px;
  padding: 1px 9px;
}

.badge--moved {
  color: var(--move);
  background: var(--move-soft);
  border: 1px solid #ddccfb;
}

.badge--renumbered {
  color: var(--ink-soft);
  background: var(--bg-grid);
  border: 1px dashed var(--line-strong);
}

.badge--same {
  color: var(--ink-faint);
  background: var(--panel-2);
}

.badge--added,
.badge--removed {
  color: var(--accent-deep);
  background: var(--accent-soft);
}

.diff-note {
  margin: 4px 0 6px;
  font-size: 12px;
  color: var(--ink-faint);
  line-height: 1.5;
}

.diff-nos {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ink-faint);
}

.no-pill {
  font-family: var(--font-mono);
  font-size: 11.5px;
  background: var(--bg-grid);
  border-radius: 6px;
  padding: 1px 8px;
  color: var(--ink-soft);
}

.no-pill--new {
  background: var(--brand-soft);
  color: var(--brand-deep);
  font-weight: 700;
}

.diff-empty {
  text-align: center;
  color: var(--ink-faint);
  padding: 40px 0;
}

.drawer-foot {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 14px 20px;
  border-top: 1px solid var(--line);
  background: var(--panel);
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 9px;
  padding: 8px 16px;
  font-size: 13.5px;
  font-weight: 700;
  cursor: pointer;
  border: 1px solid transparent;
  transition: all 0.12s ease;
}

.btn-ghost {
  background: var(--panel);
  border-color: var(--line-strong);
  color: var(--ink-soft);
}

.btn-ghost:hover:not(:disabled) {
  border-color: var(--brand);
  color: var(--brand);
}

.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.btn-primary {
  margin-left: auto;
  background: var(--brand);
  color: #fff;
}

.btn-primary:hover {
  background: var(--brand-deep);
}
</style>

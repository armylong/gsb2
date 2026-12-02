<script setup lang="ts">
import type { LogEntry } from '../lab/types'

defineProps<{ entries: LogEntry[] }>()

const kindMeta: Record<LogEntry['kind'], { label: string; cls: string }> = {
  context: { label: '层叠上下文变化', cls: 'k-context' },
  order: { label: '层序变化', cls: 'k-order' },
  clip: { label: '裁切变化', cls: 'k-clip' },
  none: { label: '改动无效', cls: 'k-none' },
  layout: { label: '定位/布局变化', cls: 'k-layout' },
}
</script>

<template>
  <div class="changelog">
    <div class="cl-title">
      <span>层变化记录</span>
      <span class="cl-hint">每次调整都会说明：这一改是否让元素所在的层发生了变化</span>
    </div>
    <p v-if="!entries.length" class="cl-empty">
      还没有调整记录。拖动上方任意控件 —— 这里会立刻解释这次改动影响的是<strong>层序</strong>、<strong>层叠上下文边界</strong>还是<strong>裁切</strong>，或者为什么<strong>没有效果</strong>。
    </p>
    <ul v-else class="cl-list">
      <li v-for="e in entries" :key="e.id" class="cl-entry" :class="kindMeta[e.kind].cls">
        <div class="cl-head">
          <span class="cl-kind">{{ kindMeta[e.kind].label }}</span>
          <code class="cl-target">{{ e.targetName }}</code>
          <span class="cl-time">{{ e.time }}</span>
        </div>
        <p class="cl-change">{{ e.title }}</p>
        <p class="cl-body">{{ e.body }}</p>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.changelog { border-top: 1px solid var(--line); padding-top: 12px; }
.cl-title { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 13px; font-weight: 800; color: var(--ink); }
.cl-hint { font-size: 11px; font-weight: 500; color: var(--ink-faint); }
.cl-empty { margin: 8px 0 0; font-size: 12px; line-height: 1.7; color: var(--ink-faint); background: var(--bg-soft); border-radius: 10px; padding: 10px 12px; }
.cl-empty strong { color: var(--brand-dark); }
.cl-list { list-style: none; margin: 10px 0 0; padding: 0; display: flex; flex-direction: column; gap: 8px; max-height: 320px; overflow-y: auto; padding-right: 2px; }
.cl-entry { border: 1px solid var(--line); border-left-width: 4px; border-radius: 10px; padding: 9px 11px; background: #fff; }
.cl-entry.k-context { border-left-color: #d97706; background: #fffdf5; }
.cl-entry.k-order { border-left-color: #4f46e5; }
.cl-entry.k-clip { border-left-color: #e11d48; background: #fff7f8; }
.cl-entry.k-none { border-left-color: #94a3b8; background: #f8fafc; }
.cl-entry.k-layout { border-left-color: #0284c7; }
.cl-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.cl-kind { font-size: 10.5px; font-weight: 800; border-radius: 5px; padding: 2px 7px; background: #e0e7ff; color: #3730a3; }
.k-context .cl-kind { background: #fde68a; color: #92400e; }
.k-clip .cl-kind { background: #fecdd3; color: #9f1239; }
.k-none .cl-kind { background: #e2e8f0; color: #475569; }
.k-layout .cl-kind { background: #bae6fd; color: #075985; }
.cl-target { font-family: var(--mono); font-size: 10.5px; background: #0f172a; color: #e2e8f0; border-radius: 4px; padding: 1px 6px; }
.cl-time { margin-left: auto; font-size: 10.5px; color: var(--ink-faint); font-variant-numeric: tabular-nums; }
.cl-change { margin: 6px 0 3px; font-size: 12.5px; font-weight: 800; color: var(--ink); }
.cl-body { margin: 0; font-size: 11.5px; line-height: 1.65; color: var(--ink-soft); }
</style>

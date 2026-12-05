<script setup lang="ts">
import type { Revision } from '../types'
import { fmtDateTime } from '../utils/format'

defineProps<{ revisions: Revision[] }>()
</script>

<template>
  <section class="rev-list" aria-label="更正记录">
    <header class="rev-list-head">
      <span class="rev-head-mark">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
        更正留痕 · 变更前后
      </span>
      <span class="rev-count">共 {{ revisions.length }} 次</span>
    </header>

    <article
      v-for="(rev, i) in [...revisions].reverse()"
      :key="rev.id"
      class="rev-item"
    >
      <div class="rev-meta">
        <span class="rev-index">第 {{ revisions.length - i }} 次更正</span>
        <span class="rev-time mono">更正到达 {{ fmtDateTime(rev.at) }}</span>
      </div>
      <p class="rev-reason">{{ rev.reason }}</p>
      <div v-for="ch in rev.changes" :key="ch.field" class="change-row">
        <span class="change-label">{{ ch.label }}</span>
        <span class="change-before">{{ ch.before }}</span>
        <svg class="change-arrow" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M5 12h14" />
          <path d="m13 6 6 6-6 6" />
        </svg>
        <span class="change-after">{{ ch.after }}</span>
      </div>
    </article>
  </section>
</template>

<style scoped>
.rev-list {
  margin-top: 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: linear-gradient(180deg, #fbf5e6, #f7efd9);
  overflow: hidden;
}
.rev-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: rgba(176, 125, 43, 0.12);
  border-bottom: 1px solid var(--line);
  font-size: 12px;
  font-weight: 700;
  color: #7c5417;
  letter-spacing: 0.04em;
}
.rev-head-mark {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.rev-count {
  font-weight: 600;
  color: var(--ink-faint);
}
.rev-item {
  padding: 10px 12px 12px;
  border-bottom: 1px dashed var(--line-strong);
}
.rev-item:last-child {
  border-bottom: none;
}
.rev-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.rev-index {
  font-size: 11px;
  font-weight: 700;
  color: #fff;
  background: var(--ochre);
  padding: 2px 7px;
  border-radius: 4px;
  letter-spacing: 0.05em;
}
.rev-time {
  font-size: 11px;
  color: var(--ink-faint);
}
.rev-reason {
  margin: 0 0 8px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--ink-soft);
}
.change-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12.5px;
  padding: 6px 8px;
  background: rgba(255, 255, 255, 0.6);
  border-radius: 6px;
}
.change-label {
  flex: none;
  min-width: 64px;
  font-weight: 700;
  color: var(--ink-soft);
}
.change-before {
  color: #a33a28;
  text-decoration: line-through;
  text-decoration-color: rgba(163, 58, 40, 0.55);
  background: var(--vermilion-soft);
  padding: 2px 8px;
  border-radius: 5px;
  word-break: break-all;
}
.change-arrow {
  flex: none;
  color: var(--ochre);
}
.change-after {
  color: var(--pine);
  font-weight: 700;
  background: var(--pine-soft);
  padding: 2px 8px;
  border-radius: 5px;
  word-break: break-all;
}
</style>

<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue'
import type { ProcessEvent } from '../types'
import { PROCESS_MAP, STATUS_META } from '../data/processes'
import { feed, away, reading } from '../store/console'
import { selectEvent, toggleExpand } from '../store/navigation'
import { READ_TRACKER_KEY } from '../ui/read-tracker'
import { fmtClock, fmtDateTime, fmtGap } from '../utils/format'
import RevisionList from './RevisionList.vue'

const props = defineProps<{ ev: ProcessEvent }>()

const rootEl = ref<HTMLElement | null>(null)
const tracker = inject(READ_TRACKER_KEY, null)

const proc = computed(() => PROCESS_MAP[props.ev.process])
const statusMeta = computed(() => STATUS_META[props.ev.status])
const expanded = computed(() => Boolean(reading.expanded[props.ev.id]))
const selected = computed(() => reading.selectedId === props.ev.id)
const unread = computed(() => away.newIds.includes(props.ev.id) && !away.read[props.ev.id])
const fresh = computed(() => feed.freshIds.includes(props.ev.id))

const cardClasses = computed(() => ({
  'is-selected': selected.value,
  'is-unread': unread.value,
  'is-late': props.ev.late,
  'is-corrected': props.ev.revisions.length > 0,
  'is-fresh': fresh.value,
  [`status-${props.ev.status}`]: true,
}))

function onCardClick() {
  selectEvent(props.ev.id)
}

function onRevBadge() {
  if (!expanded.value) toggleExpand(props.ev.id)
  else selectEvent(props.ev.id)
}

onMounted(() => {
  if (rootEl.value && tracker) tracker.observe(rootEl.value)
})
onBeforeUnmount(() => {
  if (rootEl.value && tracker) tracker.unobserve(rootEl.value)
})
</script>

<template>
  <article
    ref="rootEl"
    class="ev-card"
    :class="cardClasses"
    :data-event-id="ev.id"
    tabindex="0"
    :aria-current="selected ? 'true' : undefined"
    @click="onCardClick"
  >
    <span class="ev-accent" :style="{ background: proc.color }" aria-hidden="true" />

    <div class="ev-inner">
      <header class="ev-head">
        <div class="ev-times">
          <span class="time-block" :title="`发生时间：${fmtDateTime(ev.occurredAt)}`">
            <span class="time-tag tag-occur">发生</span>
            <span class="mono time-val">{{ fmtClock(ev.occurredAt) }}</span>
          </span>
          <svg class="time-arrow" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M5 12h14" />
            <path d="m13 6 6 6-6 6" />
          </svg>
          <span class="time-block" :title="`到达时间：${fmtDateTime(ev.arrivedAt)}`">
            <span class="time-tag tag-arrive">到达</span>
            <span class="mono time-val arrive-val">{{ fmtClock(ev.arrivedAt) }}</span>
          </span>
          <span v-if="ev.late" class="late-gap mono" :title="`迟到 ${fmtGap(ev.occurredAt, ev.arrivedAt)}，已按发生时刻插回`">
            迟 {{ fmtGap(ev.occurredAt, ev.arrivedAt) }}
          </span>
        </div>

        <div class="ev-badges">
          <span v-if="unread" class="unread-dot" title="走开期间新到，尚未浏览" aria-label="未读新条" />
          <span class="proc-tag" :style="{ color: proc.color, background: proc.soft }">
            <span class="proc-glyph" :style="{ background: proc.color }">{{ proc.glyph }}</span>
            {{ proc.name }}
          </span>
          <span class="batch-chip" :title="`批次名：${ev.batchName}`">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m12 2 9 4.5v11L12 22l-9-4.5v-11L12 2Z" />
              <path d="M12 11 3 6.5" />
              <path d="M12 11v11" />
              <path d="M12 11l9-4.5" />
            </svg>
            <span class="batch-name">{{ ev.batchName }}</span>
          </span>
          <span v-if="ev.late" class="seal-badge late-seal" title="迟到条目：按实际发生时刻插回正确位置">
            补到
          </span>
          <button
            v-if="ev.revisions.length"
            class="rev-badge"
            :class="{ 'is-open': expanded }"
            :title="`${ev.revisions.length} 次更正：查看变更前后内容`"
            @click.stop="onRevBadge"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
            </svg>
            更正{{ ev.revisions.length > 1 ? ` ×${ev.revisions.length}` : '' }}
          </button>
          <span class="status-tag" :style="{ color: statusMeta.color, background: statusMeta.bg }">
            <i class="status-dot" :style="{ background: statusMeta.dot }" />
            {{ statusMeta.label }}
          </span>
          <button
            class="expand-btn"
            :class="{ 'is-open': expanded }"
            :aria-expanded="expanded"
            :aria-label="expanded ? '收起条目详情' : '展开条目详情'"
            @click.stop="toggleExpand(ev.id)"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        </div>
      </header>

      <h3 class="ev-title">{{ ev.title }}</h3>
      <p class="ev-summary" :class="{ 'is-clamped': !expanded }">{{ ev.summary }}</p>

      <div v-if="expanded" class="ev-detail">
        <div class="facts">
          <div
            v-for="f in ev.facts"
            :key="f.key"
            class="fact"
            :class="{ 'fact-corrected': f.corrected }"
          >
            <span class="fact-label">{{ f.label }}</span>
            <span class="fact-value mono">{{ f.value }}</span>
            <span v-if="f.corrected" class="fact-flag">已更正</span>
          </div>
        </div>

        <p class="detail-text">{{ ev.detail }}</p>

        <dl class="meta-grid">
          <div class="meta-item">
            <dt>操作员</dt>
            <dd>{{ ev.operator }}</dd>
          </div>
          <div class="meta-item">
            <dt>工位</dt>
            <dd>{{ ev.station }}</dd>
          </div>
          <div class="meta-item meta-wide">
            <dt>批次</dt>
            <dd>{{ ev.batchName }}</dd>
          </div>
          <div class="meta-item">
            <dt>发生时刻</dt>
            <dd class="mono">{{ fmtDateTime(ev.occurredAt) }}</dd>
          </div>
          <div class="meta-item">
            <dt>到达时刻</dt>
            <dd class="mono">{{ fmtDateTime(ev.arrivedAt) }}</dd>
          </div>
          <div v-if="ev.late" class="meta-item">
            <dt>迟到时长</dt>
            <dd class="late-text">{{ fmtGap(ev.occurredAt, ev.arrivedAt) }}，补归位</dd>
          </div>
        </dl>

        <RevisionList :revisions="ev.revisions" />
      </div>
    </div>
  </article>
</template>

<style scoped>
.ev-card {
  position: relative;
  display: flex;
  background: var(--paper-card);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  box-shadow: var(--shadow-card);
  cursor: pointer;
  overflow: hidden;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.2s ease;
  animation: card-enter 0.28s ease both;
  scroll-margin: 90px 0;
}
.ev-card:hover {
  border-color: var(--line-strong);
  box-shadow: 0 2px 3px rgba(74, 58, 28, 0.08), 0 12px 28px -16px rgba(74, 58, 28, 0.45);
}
.ev-card.is-selected {
  border-color: var(--vermilion);
  box-shadow: 0 0 0 2px rgba(181, 64, 44, 0.28), var(--shadow-card);
  background: #fdf9ee;
}
.ev-card.is-unread {
  border-left-color: var(--vermilion);
}
.ev-card.is-late:not(.is-selected) {
  border-color: #e0c3b4;
}
.ev-card.is-fresh {
  animation: fresh-flash 2.2s ease-out both, card-enter 0.28s ease both;
}
.ev-accent {
  width: 4px;
  flex: none;
  align-self: stretch;
  opacity: 0.85;
}
.ev-card.status-error .ev-accent {
  width: 5px;
}
.ev-inner {
  flex: 1;
  min-width: 0;
  padding: 11px 14px 12px;
}

/* ---------- 头部：时间 + 徽章 ---------- */
.ev-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  flex-wrap: wrap;
}
.ev-times {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}
.time-block {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.time-tag {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 5px;
  border-radius: 4px;
  letter-spacing: 0.08em;
  line-height: 1.4;
}
.tag-occur {
  color: var(--ink-soft);
  background: #e7dfc9;
}
.tag-arrive {
  color: #33507a;
  background: var(--indigo-soft);
}
.time-val {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink);
  letter-spacing: 0.02em;
}
.arrive-val {
  color: var(--indigo);
}
.time-arrow {
  color: var(--ink-faint);
  flex: none;
}
.late-gap {
  font-size: 10.5px;
  font-weight: 700;
  color: var(--vermilion-deep);
  background: var(--vermilion-soft);
  padding: 2px 7px;
  border-radius: 999px;
  white-space: nowrap;
}

.ev-badges {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.unread-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--vermilion);
  animation: pulse-dot 1.6s ease-out infinite;
  flex: none;
}
.proc-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 700;
  padding: 3px 8px 3px 4px;
  border-radius: 999px;
  white-space: nowrap;
}
.proc-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  color: #fbf3df;
  font-family: var(--font-serif);
  font-size: 11px;
  font-weight: 700;
}
.batch-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--ink-soft);
  background: rgba(42, 37, 28, 0.05);
  border: 1px solid var(--line);
  padding: 3px 8px;
  border-radius: 999px;
  max-width: 230px;
  white-space: nowrap;
}
.batch-name {
  overflow: hidden;
  text-overflow: ellipsis;
}
.late-seal {
  color: var(--vermilion-deep);
  background: transparent;
  border: 1.5px solid var(--vermilion);
  border-radius: 4px;
  font-family: var(--font-serif);
  font-weight: 700;
  font-size: 11px;
  padding: 2px 6px;
  letter-spacing: 0.12em;
  transform: rotate(-4deg);
  box-shadow: inset 0 0 0 0.5px rgba(181, 64, 44, 0.4);
}
.rev-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 700;
  color: #7c5417;
  background: var(--ochre-soft);
  border: 1px solid rgba(176, 125, 43, 0.45);
  padding: 3px 8px;
  border-radius: 999px;
  transition: background-color 0.15s ease;
}
.rev-badge:hover {
  background: #f0dfb4;
}
.rev-badge.is-open {
  background: var(--ochre);
  color: #fff8e8;
  border-color: var(--ochre);
}
.status-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 700;
  padding: 3px 8px;
  border-radius: 999px;
}
.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
}
.expand-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  color: var(--ink-faint);
  transition: background-color 0.15s ease, color 0.15s ease;
}
.expand-btn:hover {
  background: rgba(42, 37, 28, 0.08);
  color: var(--ink);
}
.expand-btn svg {
  transition: transform 0.22s ease;
}
.expand-btn.is-open svg {
  transform: rotate(180deg);
}

/* ---------- 正文 ---------- */
.ev-title {
  margin: 8px 0 3px;
  font-family: var(--font-serif);
  font-size: 15.5px;
  font-weight: 700;
  line-height: 1.45;
  color: var(--ink);
  letter-spacing: 0.01em;
}
.ev-summary {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--ink-soft);
}
.ev-summary.is-clamped {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.ev-detail {
  margin-top: 10px;
  animation: detail-open 0.24s ease both;
}
@keyframes detail-open {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.facts {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 7px;
  margin-bottom: 10px;
}
.fact {
  position: relative;
  display: flex;
  align-items: baseline;
  gap: 7px;
  padding: 7px 10px;
  background: rgba(255, 255, 255, 0.66);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  min-width: 0;
}
.fact-label {
  font-size: 11.5px;
  color: var(--ink-faint);
  flex: none;
}
.fact-value {
  font-size: 13.5px;
  font-weight: 700;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fact-corrected {
  border-color: rgba(176, 125, 43, 0.6);
  background: #fdf6e3;
}
.fact-corrected .fact-value {
  color: #7c5417;
}
.fact-flag {
  margin-left: auto;
  flex: none;
  font-size: 10px;
  font-weight: 700;
  color: #fff;
  background: var(--ochre);
  padding: 1px 5px;
  border-radius: 4px;
}
.detail-text {
  margin: 0 0 10px;
  font-size: 13px;
  line-height: 1.85;
  color: var(--ink-soft);
  text-align: justify;
}
.meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 6px 18px;
  margin: 0;
  padding: 9px 12px;
  background: rgba(42, 37, 28, 0.04);
  border-radius: var(--radius-sm);
}
.meta-item {
  display: flex;
  gap: 8px;
  font-size: 12px;
  min-width: 0;
}
.meta-item dt {
  flex: none;
  color: var(--ink-faint);
}
.meta-item dd {
  margin: 0;
  color: var(--ink);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.meta-wide dd {
  white-space: normal;
}
.late-text {
  color: var(--vermilion-deep) !important;
}

@media (max-width: 1280px) {
  .batch-chip {
    max-width: 160px;
  }
}
</style>

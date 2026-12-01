<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { SITES } from '../data/sample'
import {
  resolutions,
  selectEvent,
  state,
  staleDecisions,
  eventsOfSite,
} from '../store'
import type { StationEvent } from '../types'

const listEl = ref<HTMLUListElement | null>(null)

function scrollSelectedIntoView(): void {
  void nextTick(() => {
    const ul = listEl.value
    const row = ul?.querySelector('.event-row.selected') as HTMLElement | null
    if (!ul || !row) return
    // 只调整列表容器自身的滚动位置，避免 scrollIntoView 连带滚动整个页面
    const ulRect = ul.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    if (rowRect.top < ulRect.top + 6) {
      ul.scrollTop -= ulRect.top - rowRect.top + 10
    } else if (rowRect.bottom > ulRect.bottom - 6) {
      ul.scrollTop += rowRect.bottom - ulRect.bottom + 10
    }
  })
}

onMounted(scrollSelectedIntoView)
watch(() => state.selectedEventId, scrollSelectedIntoView)
watch(() => [state.siteTab, state.logFilterSegment], scrollSelectedIntoView)

const list = computed<StationEvent[]>(() => {
  const all = eventsOfSite(state.siteTab)
  if (state.logFilterSegment === 'all') return all
  return all.filter((e) => e.segmentId === state.logFilterSegment)
})

const staleIds = computed(() => new Set(staleDecisions.value.map((d) => d.eventId)))

interface RowTag {
  text: string
  cls: string
}

function tagsFor(e: StationEvent): RowTag[] {
  const r = resolutions.value.get(e.id)
  const d = state.decisions[e.id]
  const tags: RowTag[] = []
  if (staleIds.value.has(e.id)) tags.push({ text: '⚠ 旧确认待复核', cls: 'badge-amber' })
  if (!r) return tags
  if (r.status === 'invalid') {
    if (d?.type === 'correct') tags.push({ text: '已人工补正', cls: 'badge-violet' })
    else tags.push({ text: '无效时间 · 待补正', cls: 'badge-red' })
  } else if (r.status === 'ambiguous') {
    if (d?.type === 'choose') tags.push({ text: '重复钟点 · 已选定', cls: 'badge-green' })
    else tags.push({ text: '钟点重复 · 2 个候选', cls: 'badge-amber' })
  } else if (e.notation === 'naive-clock') {
    tags.push({ text: '钟面时间 · 唯一映射', cls: 'badge-gray' })
  } else {
    tags.push({ text: e.notation === 'utc-timestamp' ? 'UTC 时间戳' : '带偏移戳', cls: 'badge-blue' })
  }
  return tags
}

const unresolvedCount = computed(
  () =>
    eventsOfSite(state.siteTab).filter((e) => {
      const r = resolutions.value.get(e.id)
      return (r?.status === 'ambiguous' && !state.decisions[e.id]) || (r?.status === 'invalid' && state.decisions[e.id]?.type !== 'correct')
    }).length,
)
</script>

<template>
  <section class="card" aria-label="两组站点原始事件">
    <div class="card-head" style="display: block; padding-bottom: 0">
      <h2 class="card-title" style="margin-bottom: 10px">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 4h16v16H4z" />
          <path d="M8 8h8M8 12h8M8 16h5" />
        </svg>
        两份原始日志
      </h2>
      <div class="site-tabs">
        <button
          class="site-tab"
          :class="{ active: state.siteTab === 'A' }"
          :style="{ '--tab-color': SITES.A.accent }"
          @click="state.siteTab = 'A'"
        >
          <span class="st-name">
            <span class="dot" :style="{ background: SITES.A.accent }" />
            {{ SITES.A.shortName }} · {{ SITES.A.stationName }}
          </span>
          <span class="st-log">{{ SITES.A.logName }}（{{ eventsOfSite('A').length }} 条）</span>
        </button>
        <button
          class="site-tab"
          :class="{ active: state.siteTab === 'B' }"
          :style="{ '--tab-color': SITES.B.accent }"
          @click="state.siteTab = 'B'"
        >
          <span class="st-name">
            <span class="dot" :style="{ background: SITES.B.accent }" />
            {{ SITES.B.shortName }} · {{ SITES.B.stationName }}
          </span>
          <span class="st-log">{{ SITES.B.logName }}（{{ eventsOfSite('B').length }} 条）</span>
        </button>
      </div>
    </div>

    <div class="filter-chips" style="padding-top: 12px">
      <button
        v-for="f in [
          { id: 'all', label: '全部窗口' },
          { id: 'mar-spring', label: '3·10 跳时周末' },
          { id: 'nov-fall', label: '11·3 重复周末' },
        ]"
        :key="f.id"
        class="chip"
        :class="{ active: state.logFilterSegment === f.id }"
        @click="state.logFilterSegment = f.id as typeof state.logFilterSegment"
      >
        {{ f.label }}
      </button>
      <span v-if="unresolvedCount > 0" class="badge badge-amber" style="margin-left: auto">
        {{ unresolvedCount }} 条待处理
      </span>
    </div>

    <ul ref="listEl" class="event-list">
      <li v-for="e in list" :key="e.id">
        <button
          class="event-row"
          :class="{
            selected: state.selectedEventId === e.id,
            'site-B-row': e.siteId === 'B',
            'stale-decision': staleIds.has(e.id),
          }"
          @click="selectEvent(e.id)"
        >
          <span class="event-line-no">{{ e.lineNo }}</span>
          <span class="event-main">
            <span class="event-raw">{{ e.raw }}</span>
            <span class="event-obs">{{ e.observation }}</span>
            <span class="event-tags">
              <span v-for="t in tagsFor(e)" :key="t.text" class="badge" :class="t.cls">{{ t.text }}</span>
            </span>
          </span>
        </button>
      </li>
      <li v-if="list.length === 0" class="empty-state">该窗口下没有记录</li>
    </ul>
  </section>
</template>

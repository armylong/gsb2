<script setup lang="ts">
import { computed } from 'vue'
import { SEGMENTS, SITES } from '../data/sample'
import {
  confirmClosePairs,
  confirmPair,
  eventsById,
  pairRows,
  rejectPair,
  resetPair,
  selectEvent,
  setHoverPair,
  state,
} from '../store'
import type { PairRowView } from '../lib/reconcile'

const filters = [
  { id: 'all', label: '全部' },
  { id: 'pending', label: '待确认' },
  { id: 'confirmed', label: '已确认' },
  { id: 'stale', label: '失效待复核' },
] as const

const counts = computed(() => ({
  all: pairRows.value.length,
  pending: pairRows.value.filter((r) => r.status === 'suggested').length,
  confirmed: pairRows.value.filter((r) => r.status === 'confirmed' && !r.stale).length,
  stale: pairRows.value.filter((r) => r.stale).length,
}))

const visibleRows = computed<PairRowView[]>(() => {
  switch (state.pairFilter) {
    case 'pending':
      return pairRows.value.filter((r) => r.status === 'suggested')
    case 'confirmed':
      return pairRows.value.filter((r) => r.status === 'confirmed' && !r.stale)
    case 'stale':
      return pairRows.value.filter((r) => r.stale)
    default:
      return pairRows.value
  }
})

interface Group {
  segmentId: string
  title: string
  rows: PairRowView[]
}

const groups = computed<Group[]>(() => {
  const order = [...SEGMENTS.map((s) => s.id), 'unknown']
  const map = new Map<string, PairRowView[]>()
  for (const r of visibleRows.value) {
    const list = map.get(r.segmentId) ?? []
    list.push(r)
    map.set(r.segmentId, list)
  }
  return order
    .filter((id) => map.has(id))
    .map((id) => ({
      segmentId: id,
      title: id === 'unknown' ? '历史确认（当前时区/容差设置下已不再生成）' : SEGMENTS.find((s) => s.id === id)?.title ?? id,
      rows: map.get(id)!,
    }))
})

function siteColor(eventId: string): string {
  return eventId.startsWith('A') ? SITES.A.accent : SITES.B.accent
}

function eventsRaw(id: string): string {
  return eventsById.get(id)?.raw ?? id
}

function rowClass(r: PairRowView): string {
  if (r.stale) return 'row-stale'
  if (r.status === 'confirmed') return 'row-confirmed'
  if (r.status === 'rejected') return 'row-rejected'
  return ''
}
</script>

<template>
  <section id="pairing-card" class="card" aria-label="两地事件配对核对">
    <div class="card-head">
      <h2 class="card-title">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </svg>
        配对核对（按实际时刻相隔）
      </h2>
      <span class="card-desc">容差 ±{{ state.settings.toleranceMin }} 分钟；同一候选命中多条会全部列出</span>
      <span class="spacer" />
      <button class="btn btn-sm btn-good" @click="confirmClosePairs(2)">一键确认 ≤2 分钟</button>
    </div>

    <div class="filter-chips" style="padding-top: 0">
      <button
        v-for="f in filters"
        :key="f.id"
        class="chip"
        :class="{ active: state.pairFilter === f.id }"
        @click="state.pairFilter = f.id"
      >
        {{ f.label }}（{{ counts[f.id] }}）
      </button>
    </div>

    <div class="pair-table-wrap">
      <table class="pair-table">
        <thead>
          <tr>
            <th style="width: 34%">甲站事件（钟面/偏移日志）</th>
            <th style="width: 9%"></th>
            <th style="width: 34%">乙站事件（UTC 日志）</th>
            <th style="width: 23%">核对操作</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="g in groups" :key="g.segmentId">
            <tr class="segment-group-label">
              <td colspan="4">{{ g.title }} · {{ g.rows.length }} 条</td>
            </tr>
            <tr
              v-for="r in g.rows"
              :key="r.pairId"
              class="pair-row"
              :class="rowClass(r)"
              @mouseenter="r.suggestion && setHoverPair(r.pairId)"
              @mouseleave="setHoverPair(null)"
            >
              <!-- 甲侧 -->
              <td>
                <div class="pair-side">
                  <button class="ps-id" @click="selectEvent(r.aEventId)">
                    <span class="dot" :style="{ background: siteColor(r.aEventId) }" />{{ r.aEventId }}
                  </button>
                  <div class="ps-raw">{{ r.suggestion ? eventsRaw(r.aEventId) : r.aEventId }}</div>
                  <div class="ps-utc mono">
                    候选 UTC：{{ new Date(r.aUtcMs).toISOString().replace('.000Z', 'Z') }}
                    <span v-if="r.aKey.endsWith('#correction')" class="badge badge-violet" style="margin-left:4px">补正</span>
                  </div>
                  <div v-if="r.suggestion && r.suggestion.aMatchCount > 1" class="badge badge-amber" style="margin-top:4px">
                    该甲候选命中 {{ r.suggestion.aMatchCount }} 条乙记录
                  </div>
                </div>
              </td>
              <!-- 间隔 -->
              <td class="pair-arrow">
                <span class="distance-pill" :class="r.distanceMin <= 2 ? 'tight' : r.distanceMin > 8 ? 'wide' : ''">
                  {{ r.distanceMin }}′
                </span>
                <div style="font-size:10.5px; color:var(--ink-3); margin-top:4px">相隔</div>
              </td>
              <!-- 乙侧 -->
              <td>
                <div class="pair-side">
                  <button class="ps-id" @click="selectEvent(r.bEventId)">
                    <span class="dot" :style="{ background: siteColor(r.bEventId) }" />{{ r.bEventId }}
                  </button>
                  <div class="ps-raw">{{ r.suggestion ? eventsRaw(r.bEventId) : r.bEventId }}</div>
                  <div class="ps-utc mono">
                    候选 UTC：{{ new Date(r.bUtcMs).toISOString().replace('.000Z', 'Z') }}
                  </div>
                  <div v-if="r.suggestion && r.suggestion.bMatchCount > 1" class="badge badge-amber" style="margin-top:4px">
                    该乙候选命中 {{ r.suggestion.bMatchCount }} 条甲记录
                  </div>
                </div>
              </td>
              <!-- 操作 -->
              <td>
                <div class="row-actions">
                  <template v-if="r.stale">
                    <span class="badge badge-red">旧确认失效</span>
                    <button v-if="r.suggestion" class="btn btn-sm btn-primary" @click="confirmPair(r.pairId)">重新确认</button>
                    <button class="btn btn-sm btn-ghost" @click="resetPair(r.pairId)">撤销</button>
                  </template>
                  <template v-else-if="r.status === 'confirmed'">
                    <span class="badge badge-green">✓ 已确认</span>
                    <button class="btn btn-sm btn-ghost" @click="resetPair(r.pairId)">撤销确认</button>
                  </template>
                  <template v-else-if="r.status === 'rejected'">
                    <span class="badge badge-gray">已拒绝</span>
                    <button class="btn btn-sm btn-ghost" @click="resetPair(r.pairId)">恢复建议</button>
                  </template>
                  <template v-else>
                    <span v-if="r.multi" class="badge badge-amber">一对多 · 请人工裁定</span>
                    <button class="btn btn-sm btn-primary" @click="confirmPair(r.pairId)">确认配对</button>
                    <button class="btn btn-sm btn-ghost" @click="rejectPair(r.pairId)">不配对</button>
                  </template>
                </div>
                <div v-if="r.stale" class="stale-reasons">
                  <span v-for="reason in r.staleReasons" :key="reason">· {{ reason }}</span>
                </div>
                <div v-if="!r.suggestion && !r.stale" class="card-desc" style="margin-top:5px">
                  当前设置下该候选组合不再生成
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
      <div v-if="groups.length === 0" class="empty-state">
        当前筛选下没有配对记录。调大容差或切换时区设置后会重新计算。
      </div>
    </div>
  </section>
</template>

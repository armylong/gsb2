<script setup lang="ts">
import { computed } from 'vue'
import { state, act } from '../store'
import { getSample } from '../samples'
import {
  computeGaps,
  filterGaps,
  GAP_META,
  effectiveGroups,
} from '../analysis'
import { fmtMD } from '../date'
import CellLanes from './CellLanes.vue'
import type { GapKind, GapSegment } from '../types'

const sample = computed(() => getSample(state.sampleId))
const year = computed(() => sample.value.season.start.slice(0, 4))

const kindOrder: GapKind[] = ['bridge', 'reserved', 'head', 'tail', 'unplanted']

const baseGaps = computed<GapSegment[]>(() =>
  computeGaps(
    sample.value.season,
    sample.value.cellCount,
    state.draft.reserved,
    effectiveGroups(state.draft, state.gapSource),
  ),
)

const filtered = computed<GapSegment[]>(() =>
  filterGaps(baseGaps.value, state.filters, sample.value.season),
)

const kindCounts = computed(() => {
  const map = new Map<GapKind, number>()
  for (const g of filtered.value) map.set(g.kind, (map.get(g.kind) ?? 0) + 1)
  return map
})

function groupName(id?: string): string {
  if (!id) return '—'
  return state.draft.groups.find((g) => g.id === id)?.name ?? '—'
}

function onCellChange(e: Event): void {
  const v = (e.target as HTMLSelectElement).value
  act.patchFilters({ cell: v === 'all' ? 'all' : Number(v) })
}

function onDate(key: 'from' | 'to', e: Event): void {
  const v = (e.target as HTMLInputElement).value
  if (v) act.patchFilters({ [key]: v } as Partial<typeof state.filters>)
}

function onMinDays(e: Event): void {
  act.patchFilters({ minDays: Number((e.target as HTMLSelectElement).value) })
}

function toggleKind(k: GapKind): void {
  const has = state.filters.kinds.includes(k)
  act.patchFilters({
    kinds: has ? state.filters.kinds.filter((x) => x !== k) : [...state.filters.kinds, k],
  })
}

function applyPreset(which: 'spring' | 'summer' | 'autumn'): void {
  const y = year.value
  if (which === 'spring') act.patchFilters({ from: `${y}-03-01`, to: `${y}-05-31` })
  if (which === 'summer') act.patchFilters({ from: `${y}-06-01`, to: `${y}-08-31` })
  if (which === 'autumn') act.patchFilters({ from: `${y}-09-01`, to: sample.value.season.end })
}

function isSelected(g: GapSegment): boolean {
  const r = state.selectedGap
  return (
    !!r &&
    r.source === state.gapSource &&
    r.cell === g.cell &&
    r.startOrd === g.startOrd &&
    r.endOrd === g.endOrd
  )
}

function pickGap(g: GapSegment): void {
  act.selectGap(g, state.gapSource)
  document.getElementById('fix-advisor')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
</script>

<template>
  <section class="card">
    <div class="card-head">
      <h2 class="card-title">③ 按位置与日期查空档</h2>
      <span class="card-sub">区分「本来打算空着」的固定留白与「本该续上」的断档</span>
      <span style="flex: 1"></span>
      <div class="seg" aria-label="空档分析基准">
        <button type="button" :class="{ active: state.gapSource === 'plan' }" @click="act.setGapSource('plan')">
          当前试法
        </button>
        <button type="button" :class="{ active: state.gapSource === 'sim' }" @click="act.setGapSource('sim')">
          迟开模拟
        </button>
      </div>
    </div>

    <div class="filter-bar">
      <div class="field">
        <label for="f-cell">位置（格）</label>
        <select id="f-cell" class="input" :value="String(state.filters.cell)" @change="onCellChange">
          <option value="all">全部格子</option>
          <option v-for="i in sample.cellCount" :key="i" :value="i - 1">
            第 {{ i }} 格{{ state.draft.reserved.includes(i - 1) ? '（留白）' : '' }}
          </option>
        </select>
      </div>

      <div class="field">
        <label for="f-from">日期起</label>
        <input id="f-from" type="date" class="input" :value="state.filters.from" @change="onDate('from', $event)" />
      </div>
      <div class="field">
        <label for="f-to">日期止</label>
        <input id="f-to" type="date" class="input" :value="state.filters.to" @change="onDate('to', $event)" />
      </div>

      <div class="field">
        <label for="f-min">最短天数</label>
        <select id="f-min" class="input" :value="state.filters.minDays" @change="onMinDays">
          <option :value="1">≥ 1 天</option>
          <option :value="2">≥ 2 天</option>
          <option :value="3">≥ 3 天</option>
          <option :value="7">≥ 7 天</option>
        </select>
      </div>

      <div class="kind-checks">
        <button
          v-for="k in kindOrder"
          :key="k"
          type="button"
          class="kind-check"
          :class="{ on: state.filters.kinds.includes(k) }"
          :style="{ '--kc': GAP_META[k].color, '--kc-text': GAP_META[k].text } as Record<string, string>"
          @click="toggleKind(k)"
        >
          <span class="kc-dot" :style="{ background: GAP_META[k].color }"></span>{{ GAP_META[k].label }}
          <span v-if="kindCounts.get(k)" style="opacity: 0.7">·{{ kindCounts.get(k) }}</span>
        </button>
      </div>

      <div style="display: flex; gap: 6px; flex-wrap: wrap; width: 100%">
        <button type="button" class="btn btn-sm" @click="applyPreset('spring')">春季 3–5 月</button>
        <button type="button" class="btn btn-sm" @click="applyPreset('summer')">夏季 6–8 月</button>
        <button type="button" class="btn btn-sm" @click="applyPreset('autumn')">秋季 9–11 月</button>
        <button type="button" class="btn btn-sm" @click="act.resetFilters()">重置筛选</button>
      </div>
    </div>

    <div v-if="state.preview" class="badge badge-good" style="margin-bottom: 10px; padding: 6px 12px; font-size: 12px">
      调期预览中：俯视图小条与全季时间条已按预览平移；下方泳道和列表仍按「{{ state.gapSource === 'plan' ? '当前试法' : '迟开模拟' }}」基准口径统计。
      <button type="button" class="btn btn-sm" style="margin-left: 8px" @click="act.cancelPreview()">取消预览</button>
    </div>

    <CellLanes :source="state.gapSource" />

    <div class="result-line">
      <span class="result-count">共查到 {{ filtered.length }} 段空档（点击任意一段查看调期建议）</span>
    </div>

    <div class="gap-list">
      <button
        v-for="g in filtered"
        :key="g.id"
        type="button"
        class="gap-card"
        :class="{ selected: isSelected(g) }"
        :style="{ '--gc': GAP_META[g.kind].color } as Record<string, string>"
        @click="pickGap(g)"
      >
        <div class="gap-card-top">
          <span class="gap-card-title">第 {{ g.cell + 1 }} 格</span>
          <span class="badge" :class="`badge-${g.kind}`">{{ GAP_META[g.kind].label }}</span>
          <span class="gap-card-dates">{{ fmtMD(g.startOrd) }} – {{ fmtMD(g.endOrd) }}</span>
          <span class="badge badge-neutral">{{ g.days }} 天</span>
        </div>
        <div class="gap-card-foot">
          <template v-if="g.kind === 'reserved'">
            这是保留的固定留白格，空档属于设计内的空白，不需要续花。
          </template>
          <template v-else-if="g.kind === 'bridge'">
            两侧都有花组：{{ groupName(g.leftId) }} → {{ groupName(g.rightId) }}，属于本来应该续上的断档。
          </template>
          <template v-else-if="g.kind === 'head'">
            季节开头的空白，右侧第一茬是「{{ groupName(g.rightId) }}」，可考虑提前或补早春花。
          </template>
          <template v-else-if="g.kind === 'tail'">
            季节末尾的空白，左侧最后一茬是「{{ groupName(g.leftId) }}」，可考虑推后或补秋花。
          </template>
          <template v-else>这一格整季没有花组覆盖，需要扩大相邻花组覆盖或新增花组。</template>
        </div>
      </button>
      <div v-if="filtered.length === 0" class="empty-hint">
        当前筛选条件下没有空档。可以放宽日期范围、最短天数或勾选更多空档类型。
      </div>
    </div>
  </section>
</template>

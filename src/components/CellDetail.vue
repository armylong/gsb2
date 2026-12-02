<script setup lang="ts">
import { computed } from 'vue'
import { state, act, displayEff } from '../store'
import { getSample, emojiFor } from '../samples'
import { computeGaps, GAP_META, groupsOnCell, effectiveGroups } from '../analysis'
import { ordFromISO, fmtMD } from '../date'
import type { EffGroup } from '../analysis'
import type { GapSource } from '../types'

const sample = computed(() => getSample(state.sampleId))
const cell = computed(() => state.selectedCell ?? 0)

const source = computed<GapSource>(() => (state.mode === 'sim' ? 'sim' : 'plan'))
const eff = computed<EffGroup[]>(() => displayEff(source.value))
const simEff = computed<EffGroup[]>(() => effectiveGroups(state.draft, 'sim'))

const order = computed<EffGroup[]>(() => groupsOnCell(eff.value, cell.value))
const cellGaps = computed(() =>
  computeGaps(sample.value.season, sample.value.cellCount, state.draft.reserved, eff.value).filter(
    (g) => g.cell === cell.value,
  ),
)
const reserved = computed(() => state.draft.reserved.includes(cell.value))

function simInfo(g: EffGroup): EffGroup | undefined {
  return simEff.value.find((e) => e.group.id === g.group.id)
}

function scrollToAdvisor(): void {
  document.getElementById('fix-advisor')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function pickGap(gapId: string): void {
  const g = cellGaps.value.find((x) => x.id === gapId)
  if (!g) return
  act.selectGap(g, source.value)
  scrollToAdvisor()
}
</script>

<template>
  <section v-if="state.selectedCell !== null" class="card cell-detail">
    <div class="cell-detail-head">
      <h2 class="card-title">🔎 第 {{ cell + 1 }} 格 · 开花先后</h2>
      <span class="badge" :class="reserved ? 'badge-reserved' : 'badge-neutral'">
        {{ reserved ? '固定留白格' : `覆盖花组 ${order.length} 组` }}
      </span>
      <span style="flex: 1"></span>
      <button
        type="button"
        class="btn btn-sm"
        :class="reserved ? 'btn-primary' : ''"
        @click="act.toggleReserved(cell)"
      >
        {{ reserved ? '取消固定留白' : '设为固定留白（限 2 格）' }}
      </button>
      <button type="button" class="btn btn-sm" @click="act.selectCell(null)">关闭</button>
    </div>

    <p class="card-sub" style="margin: 6px 0 0">
      按开始日排序；日期与上方格子小条、全季时间条使用同一套计算，跨月和只隔一天的交接完全一致。
    </p>

    <div class="order-list">
      <div v-for="(e, idx) in order" :key="e.group.id" class="order-item">
        <span class="order-no">{{ idx + 1 }}</span>
        <span class="dot" :style="{ background: e.group.color, marginTop: '5px' }"></span>
        <div class="order-main">
          <div class="order-title">
            <span>{{ emojiFor(e.group.variety) }} {{ e.group.name }}</span>
            <span class="badge badge-neutral">{{ e.group.variety }}</span>
            <span v-if="e.group.fixed" class="lock-tag">🔒 固定</span>
            <span v-if="e.offset !== 0" class="badge badge-head">模拟偏移 {{ e.offset > 0 ? '+' : '' }}{{ e.offset }}天</span>
          </div>
          <div class="order-dates">
            {{ fmtMD(e.startOrd) }} – {{ fmtMD(e.endOrd - 1) }}（{{ e.group.duration }} 天）
            ｜覆盖第 {{ e.group.cellStart + 1 }}–{{ e.group.cellStart + e.group.cover }} 格
          </div>
          <div
            v-if="state.mode === 'compare' && simInfo(e) && simInfo(e)!.startOrd !== e.startOrd"
            class="order-dates"
            style="color: var(--green-deep)"
          >
            迟开模拟：{{ fmtMD(simInfo(e)!.startOrd) }} – {{ fmtMD(simInfo(e)!.endOrd - 1) }}
            （{{ e.group.fixed ? '固定不动' : `品种偏移 ${state.draft.offsets[e.group.variety] ?? 0} 天` }}）
          </div>
        </div>
        <button
          type="button"
          class="btn btn-sm"
          @click="act.selectGroup(e.group.id)"
        >
          编辑
        </button>
      </div>
      <div v-if="order.length === 0" class="empty-hint">
        这一格当前没有任何花组覆盖——可以在右侧把相邻花组的覆盖格数调大，或新增花组。
      </div>
    </div>

    <div v-if="cellGaps.length" class="order-gaps">
      <div class="section-title" style="margin-top: 12px">这一格的空档（点击进入调期建议）</div>
      <button
        v-for="g in cellGaps"
        :key="g.id"
        type="button"
        class="gap-card"
        :style="{ '--gc': GAP_META[g.kind].color } as Record<string, string>"
        @click="pickGap(g.id)"
      >
        <div class="gap-card-top">
          <span class="badge" :class="`badge-${g.kind}`">{{ GAP_META[g.kind].label }}</span>
          <span class="gap-card-dates">{{ fmtMD(g.startOrd) }} – {{ fmtMD(g.endOrd) }} · {{ g.days }} 天</span>
        </div>
      </button>
    </div>
  </section>
</template>

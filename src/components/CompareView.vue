<script setup lang="ts">
import { computed } from 'vue'
import { store, diffReport } from '../stores/arrange'
import { CATEGORY_META } from '../domain/diff'
import { groupColor } from '../domain/colors'
import { rangeText, specWidth } from '../domain/placement'
import NumberRuler from './NumberRuler.vue'
import AppIcon from './AppIcon.vue'
import type { GroupDiff, LightGroup, PatchVersion } from '../types'

const state = store.state
const report = diffReport

const filters = [
  { id: 'changed', label: '有变更' },
  { id: 'all', label: '全部配对' },
  { id: 'renamed', label: '只看改名' },
  { id: 'moved', label: '只看号码变化' },
  { id: 'spec', label: '只看型号变化' },
  { id: 'unchanged', label: '未变' },
] as const

const visibleDiffs = computed<GroupDiff[]>(() => {
  const f = state.compareFilter
  return report.value.pairs.filter((d) => {
    if (f === 'all') return true
    if (f === 'changed') return d.category !== 'unchanged'
    if (f === 'unchanged') return d.category === 'unchanged'
    if (f === 'renamed') return d.renamed
    if (f === 'moved') return d.moved
    if (f === 'spec') return d.respeced
    return true
  })
})

const diffById = computed(() => new Map(report.value.pairs.map((d) => [d.id, d])))

function zoneNameOf(zoneId: string | undefined): string {
  if (!zoneId) return '—'
  return state.zones.find((z) => z.id === zoneId)?.name ?? zoneId
}

function groupsOfZone(version: PatchVersion, zoneId: string): LightGroup[] {
  return version.groups
    .filter((g) => g.zoneId === zoneId)
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
}

function locatePair(d: GroupDiff): void {
  store.highlightPair(d.id)
  document.getElementById(`cmp-show-${d.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}
</script>

<template>
  <div style="display:flex; flex-direction:column; gap:16px">
    <!-- 统计 -->
    <div class="compare-stats">
      <div class="stat-tile accent-amber"><div class="v">{{ report.counts.total }}</div><div class="k">稳定 ID 配对</div></div>
      <div class="stat-tile" style="--x:1"><div class="v" style="color: var(--cyan)">{{ report.counts.renamed }}</div><div class="k">名称变化</div></div>
      <div class="stat-tile accent-cyan"><div class="v">{{ report.counts.moved }}</div><div class="k">号码/分区变化</div></div>
      <div class="stat-tile" style="--x:1"><div class="v" style="color: var(--purple)">{{ report.counts.respeced }}</div><div class="k">规格/宽度变化</div></div>
      <div class="stat-tile accent-green"><div class="v">{{ report.counts.changed }}</div><div class="k">有变更灯组</div></div>
    </div>

    <div class="card card-pad compare-filters">
      <AppIcon name="filter" :size="15" style="color: var(--text-faint)" />
      <button
        v-for="f in filters"
        :key="f.id"
        class="filter-chip"
        :class="{ 'is-active': state.compareFilter === f.id }"
        @click="store.setCompareFilter(f.id)"
      >
        {{ f.label }}
      </button>
      <span style="margin-left:auto; font-size:12px; color:var(--text-faint)">
        配对依据：灯组稳定 ID —— 改名后仍能找到原项
      </span>
    </div>

    <!-- 并排两版 -->
    <div class="compare-grid">
      <section class="card version-col">
        <div class="version-col-head">
          <span class="version-tag reh">排练版</span>
          <span class="vc-count">{{ state.rehearsal.groups.length }} 组 · 基线快照（只读对照）</span>
        </div>
        <div v-for="z in state.zones" :key="`reh-${z.id}`" class="compare-zone">
          <div class="compare-zone-title">
            <span class="zone-index" style="width:20px;height:20px;font-size:11px">{{ z.order }}</span>
            {{ z.name }}
            <span class="zrange">{{ z.min }}–{{ z.max }}</span>
          </div>
          <div class="compare-ruler-wrap" style="--cell:24px; --cell-gap:3px">
            <NumberRuler
              :zone="z"
              :groups="state.rehearsal.groups"
              :specs="state.specs"
              :linked-group-id="state.compareHighlightId"
              :interactive="false"
            />
          </div>
          <button
            v-for="g in groupsOfZone(state.rehearsal, z.id)"
            :id="`cmp-reh-${g.id}`"
            :key="`reh-row-${g.id}`"
            type="button"
            class="cmp-row"
            :class="{ 'is-pair-hl': state.compareHighlightId === g.id }"
            @mouseenter="store.highlightPair(g.id)"
            @click="store.highlightPair(g.id)"
          >
            <span class="group-dot" :style="{ background: groupColor(g.id) }" />
            <span class="cmp-name">{{ g.name }}</span>
            <span v-if="g.locked" class="cmp-lock"><AppIcon name="lock" :size="13" /></span>
            <span class="cmp-meta">
              <span
                class="cmp-range"
                :class="{ 'change-range-hl': diffById.get(g.id)?.moved && state.compareHighlightId === g.id }"
              >{{ rangeText(g.start, specWidth(state.specs, g.specId)) }}</span>
              <span
                class="cmp-spec"
                :class="{ 'change-spec-hl': diffById.get(g.id)?.respeced && state.compareHighlightId === g.id }"
                :title="state.specs.find((s) => s.id === g.specId)?.name"
              >{{ state.specs.find((s) => s.id === g.specId)?.name }}</span>
            </span>
          </button>
        </div>
      </section>

      <section class="card version-col">
        <div class="version-col-head">
          <span class="version-tag show">演出版</span>
          <span class="vc-count">{{ state.show.groups.length }} 组 · 当前安排（可在安排表编辑）</span>
        </div>
        <div v-for="z in state.zones" :key="`show-${z.id}`" class="compare-zone">
          <div class="compare-zone-title">
            <span class="zone-index" style="width:20px;height:20px;font-size:11px">{{ z.order }}</span>
            {{ z.name }}
            <span class="zrange">{{ z.min }}–{{ z.max }}</span>
          </div>
          <div class="compare-ruler-wrap" style="--cell:24px; --cell-gap:3px">
            <NumberRuler
              :zone="z"
              :groups="state.show.groups"
              :specs="state.specs"
              :linked-group-id="state.compareHighlightId"
              :interactive="false"
            />
          </div>
          <button
            v-for="g in groupsOfZone(state.show, z.id)"
            :id="`cmp-show-${g.id}`"
            :key="`show-row-${g.id}`"
            type="button"
            class="cmp-row"
            :class="{ 'is-pair-hl': state.compareHighlightId === g.id }"
            @mouseenter="store.highlightPair(g.id)"
            @click="store.highlightPair(g.id)"
          >
            <span class="group-dot" :style="{ background: groupColor(g.id) }" />
            <span class="cmp-name" :class="{ 'change-name-hl': diffById.get(g.id)?.renamed }">{{ g.name }}</span>
            <span v-if="g.locked" class="cmp-lock"><AppIcon name="lock" :size="13" /></span>
            <span class="cmp-meta">
              <span class="cmp-range" :class="{ 'change-range-hl': diffById.get(g.id)?.moved }">
                {{ rangeText(g.start, specWidth(state.specs, g.specId)) }}
              </span>
              <span
                class="cmp-spec"
                :class="{ 'change-spec-hl': diffById.get(g.id)?.respeced }"
                :title="state.specs.find((s) => s.id === g.specId)?.name"
              >{{ state.specs.find((s) => s.id === g.specId)?.name }}</span>
            </span>
          </button>
        </div>
      </section>
    </div>

    <!-- 变更对照清单 -->
    <section class="card card-pad">
      <h2 class="card-title"><AppIcon name="compare" :size="16" /> 变更对照清单（{{ visibleDiffs.length }} 项）</h2>
      <p class="card-sub">每张卡片按稳定 ID 配对左右两版；点击卡片可在上方并排表中定位并联动高亮。</p>
      <div class="change-list" style="margin-top: 12px">
        <article
          v-for="d in visibleDiffs"
          :key="d.id"
          class="change-card"
          :class="{ 'is-hl': state.compareHighlightId === d.id }"
          @click="locatePair(d)"
        >
          <div class="change-card-top">
            <span class="badge" :class="`badge-${CATEGORY_META[d.category].tone}`">{{ CATEGORY_META[d.category].label }}</span>
            <span class="change-card-id">{{ d.id }}</span>
            <span class="change-card-zone">{{ zoneNameOf(d.show?.zoneId ?? d.rehearsal?.zoneId) }}</span>
            <span class="spacer" />
            <span class="dim-tag rename" v-if="d.renamed">改名</span>
            <span class="dim-tag number" v-if="d.moved">改号码{{ d.zoneChanged ? '·换分区' : '' }}</span>
            <span class="dim-tag spec" v-if="d.respeced">换型号</span>
            <span class="dim-tag none" v-if="d.category === 'unchanged'">一致</span>
          </div>

          <div class="change-flows">
            <div class="flow-box">
              <div class="flow-ver">排练版</div>
              <div class="flow-name" :class="{ 'change-name-hl': d.renamed }">{{ d.rehearsal?.name ?? '（无此灯组）' }}</div>
              <div class="flow-detail">
                号码 {{ d.rangeBefore ?? '—' }} · {{ d.specBefore ?? '—' }}
              </div>
            </div>
            <AppIcon name="arrowRight" :size="20" class="flow-arrow" />
            <div class="flow-box is-after">
              <div class="flow-ver">演出版</div>
              <div class="flow-name" :class="{ 'change-name-hl': d.renamed }">{{ d.show?.name ?? '（已删除）' }}</div>
              <div class="flow-detail">
                号码 {{ d.rangeAfter ?? '—' }} · {{ d.specAfter ?? '—' }}
              </div>
            </div>
          </div>
        </article>

        <div v-if="visibleDiffs.length === 0" class="empty-state">
          <div class="es-ico"><AppIcon name="check" :size="22" /></div>
          <h4>该筛选下没有配对项</h4>
          <p>试试切换到「全部配对」。</p>
        </div>
      </div>
    </section>
  </div>
</template>

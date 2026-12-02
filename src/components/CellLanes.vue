<script setup lang="ts">
import { computed } from 'vue'
import { state, act } from '../store'
import { getSample } from '../samples'
import { computeGaps, GAP_META, groupsOnCell, effectiveGroups, type EffGroup } from '../analysis'
import { ordFromISO, fmtMD } from '../date'
import { barGeom, gapGeom, hatchStyle, stackIntervals } from '../viz'
import type { GapSegment, GapSource } from '../types'

const props = defineProps<{ source: GapSource }>()

const sample = computed(() => getSample(state.sampleId))
const sOrd = computed(() => ordFromISO(sample.value.season.start))
const eOrd = computed(() => ordFromISO(sample.value.season.end))
const dayCount = computed(() => eOrd.value - sOrd.value + 1)

/** 泳道查询始终基于基准方案（预览是顾问里的 what-if，不改变查询口径） */
const eff = computed<EffGroup[]>(() => effectiveGroups(state.draft, props.source))
const gaps = computed<GapSegment[]>(() =>
  computeGaps(sample.value.season, sample.value.cellCount, state.draft.reserved, eff.value),
)

interface LaneBar extends EffGroup {
  stack: number
  top: number
}
interface LaneVM {
  cell: number
  reserved: boolean
  bars: LaneBar[]
  gaps: GapSegment[]
  height: number
}

const lanes = computed<LaneVM[]>(() =>
  Array.from({ length: sample.value.cellCount }, (_, cell) => {
    const raw = groupsOnCell(eff.value, cell)
    const stacked = stackIntervals(raw)
    const bars: LaneBar[] = stacked.map((b) => ({ ...b, top: 2 + b.stack * 12 }))
    const maxStack = bars.reduce((m, b) => Math.max(m, b.stack), -1)
    return {
      cell,
      reserved: state.draft.reserved.includes(cell),
      bars,
      gaps: gaps.value.filter((g) => g.cell === cell),
      height: Math.max(38, 6 + (maxStack + 1) * 12),
    }
  }),
)

function isSelected(g: GapSegment): boolean {
  const r = state.selectedGap
  return (
    !!r &&
    r.source === props.source &&
    r.cell === g.cell &&
    r.startOrd === g.startOrd &&
    r.endOrd === g.endOrd
  )
}

function pickGap(g: GapSegment): void {
  act.selectGap(g, props.source)
  document.getElementById('fix-advisor')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function barTitle(b: LaneBar): string {
  return `${b.group.name}｜${fmtMD(b.startOrd)}–${fmtMD(b.endOrd - 1)}`
}
</script>

<template>
  <div class="lanes" role="img" aria-label="按格合并的全季时间条，斜纹段为空档，可点击">
    <div v-for="lane in lanes" :key="lane.cell" class="lane-row">
      <div class="lane-name">
        {{ lane.cell + 1 }} 号
        <span v-if="lane.reserved" class="lane-res">留白</span>
      </div>
      <div class="lane-track" :style="{ height: `${lane.height}px` }">
        <button
          v-for="g in lane.gaps"
          :key="g.id"
          type="button"
          class="lane-gap"
          :class="{ selected: isSelected(g) }"
          :style="{
            ...gapGeom(g, sOrd, dayCount),
            ...hatchStyle(GAP_META[g.kind].color),
            minWidth: g.days <= 2 ? '7px' : '3px',
          }"
          :title="`第 ${lane.cell + 1} 格 · ${GAP_META[g.kind].label} · ${fmtMD(g.startOrd)}–${fmtMD(
            g.endOrd,
          )} · ${g.days} 天（点击调期）`"
          :aria-label="`第 ${lane.cell + 1} 格 ${GAP_META[g.kind].label} ${g.days} 天`"
          @click="pickGap(g)"
        >
          <span v-if="g.days <= 2" class="gap-tick"></span>
        </button>
        <div
          v-for="b in lane.bars"
          :key="b.group.id"
          class="lane-bar"
          :style="{
            ...barGeom(b.startOrd, b.endOrd, sOrd, dayCount),
            top: `${b.top}px`,
            backgroundColor: b.group.color,
          }"
          :title="barTitle(b)"
        >
          {{ b.group.variety }}
        </div>
      </div>
    </div>
  </div>
</template>

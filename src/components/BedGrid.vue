<script setup lang="ts">
import { computed } from 'vue'
import { state, act, displayEff } from '../store'
import { getSample, emojiFor } from '../samples'
import { computeGaps, GAP_META, groupsOnCell, type EffGroup } from '../analysis'
import { ordFromISO, fmtMD, dayCenterPct } from '../date'
import { barGeom, gapGeom, hatchStyle } from '../viz'
import type { GapSegment, GapSource } from '../types'

const props = defineProps<{ source: GapSource; label: string; tag?: string }>()

const sample = computed(() => getSample(state.sampleId))
const sOrd = computed(() => ordFromISO(sample.value.season.start))
const eOrd = computed(() => ordFromISO(sample.value.season.end))
const dayCount = computed(() => eOrd.value - sOrd.value + 1)

/** 所有视图共用同一套有效花期计算（预览平移也会反映到小条上） */
const eff = computed<EffGroup[]>(() => displayEff(props.source))
const gaps = computed<GapSegment[]>(() =>
  computeGaps(sample.value.season, sample.value.cellCount, state.draft.reserved, eff.value),
)
const cursorPct = computed(() => dayCenterPct(state.cursorOrd, sOrd.value, dayCount.value))

interface TileVM {
  cell: number
  no: number
  reserved: boolean
  active?: EffGroup
  activeCount: number
  currentGap?: GapSegment
  bars: EffGroup[]
  cellGaps: GapSegment[]
}

const tiles = computed<TileVM[]>(() =>
  Array.from({ length: sample.value.cellCount }, (_, cell) => {
    const bars = groupsOnCell(eff.value, cell)
    const cellGaps = gaps.value.filter((g) => g.cell === cell)
    const cursor = state.cursorOrd
    const activeList = bars.filter((e) => cursor >= e.startOrd && cursor < e.endOrd)
    const active = activeList.length
      ? [...activeList].sort((a, b) => b.startOrd - a.startOrd)[0]
      : undefined
    const currentGap = cellGaps.find((g) => cursor >= g.startOrd && cursor <= g.endOrd)
    return {
      cell,
      no: cell + 1,
      reserved: state.draft.reserved.includes(cell),
      active,
      activeCount: activeList.length,
      currentGap,
      bars,
      cellGaps,
    }
  }),
)

function barTitle(e: EffGroup): string {
  return `${e.group.name}｜${fmtMD(e.startOrd)} – ${fmtMD(e.endOrd - 1)}（${e.group.duration} 天）${
    e.offset !== 0 ? `｜偏移 ${e.offset > 0 ? '+' : ''}${e.offset} 天` : ''
  }`
}
</script>

<template>
  <div class="board-block">
    <div class="board-label">
      <span>🌿 {{ label }}</span>
      <span v-if="tag" class="board-tag">{{ tag }}</span>
      <span style="flex: 1"></span>
      <span class="board-tag">游标日期 {{ fmtMD(state.cursorOrd) }}</span>
    </div>
    <div style="overflow-x: auto">
      <div
        class="bed-grid"
        :style="{
          gridTemplateColumns: `repeat(${sample.cellCount}, minmax(0, 1fr))`,
          minWidth: `${sample.cellCount * 68}px`,
        }"
      >
        <button
          v-for="t in tiles"
          :key="t.cell"
          type="button"
          class="cell-tile"
          :class="{ selected: state.selectedCell === t.cell, reserved: t.reserved }"
          :aria-label="`第 ${t.no} 格花坛，点击查看开花顺序`"
          @click="act.toggleCellSelect(t.cell)"
        >
          <div class="cell-top">
            <span class="cell-no">{{ String(t.no).padStart(2, '0') }} 号格</span>
            <span v-if="t.reserved" class="cell-res-tag">留白</span>
          </div>

          <div v-if="t.active" class="cell-flower">
            <span class="emoji">{{ emojiFor(t.active.group.variety) }}</span>
            <span class="fname">{{ t.active.group.variety }}</span>
            <span v-if="t.activeCount > 1" class="badge badge-neutral" style="padding: 0 5px">
              +{{ t.activeCount - 1 }}
            </span>
          </div>
          <div
            v-else
            class="cell-empty"
            :style="{ color: t.currentGap ? GAP_META[t.currentGap.kind].text : 'var(--muted)' }"
            :title="
              t.currentGap
                ? `${GAP_META[t.currentGap.kind].label}：${fmtMD(t.currentGap.startOrd)}–${fmtMD(
                    t.currentGap.endOrd,
                  )}，${t.currentGap.days} 天`
                : ''
            "
          >
            <template v-if="t.reserved">固定留白</template>
            <template v-else-if="t.currentGap">
              {{ GAP_META[t.currentGap.kind].short }} · {{ t.currentGap.days }}天
            </template>
            <template v-else>无安排</template>
          </div>

          <div class="cell-mini">
            <div
              v-for="g in t.cellGaps"
              :key="`gap-${g.id}`"
              class="mini-gap"
              :style="{ ...gapGeom(g, sOrd, dayCount), ...hatchStyle(GAP_META[g.kind].color) }"
            ></div>
            <div
              v-for="e in t.bars"
              :key="e.group.id"
              class="mini-bar"
              :style="barGeom(e.startOrd, e.endOrd, sOrd, dayCount)"
              :title="barTitle(e)"
            ></div>
            <div class="mini-cursor" :style="{ left: `${cursorPct}%` }"></div>
          </div>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import MeasureCard, { type CardMembership } from './MeasureCard.vue'
import MarkOverlay from './MarkOverlay.vue'
import {
  addMeasure,
  deleteMeasure,
  handleCardClick,
  moveMeasureBy,
  reorderMeasure,
  renameMeasure,
  selectMark,
  setActivePos,
  state,
} from '../core/store'
import { buildScoreIndex } from '../core/engine'
import { markColor } from '../core/validation'
import { CARD_GAP, contentWidth } from '../core/layout'
import { frameShort } from '../core/format'

const scrollRef = ref<HTMLElement | null>(null)

const index = computed(() => buildScoreIndex(state.measures))

/** 每张卡片属于哪些记号的哪一段（卡片上的彩色点 + 悬停说明）。 */
const membershipsByMeasure = computed<Record<string, CardMembership[]>>(() => {
  const map: Record<string, CardMembership[]> = {}
  const order = index.value
  const add = (measureId: string, mem: CardMembership) => {
    ;(map[measureId] ??= []).push(mem)
  }
  for (const mark of state.marks) {
    const color = markColor(state.marks, mark.id)
    if (mark.kind === 'repeat') {
      const lo = order.indexOf(mark.startId)
      const hi = order.indexOf(mark.endId)
      if (lo < 0 || hi < 0) continue
      for (let i = lo; i <= hi; i++) {
        add(state.measures[i].id, {
          markId: mark.id,
          color,
          title: `记号「${mark.name}」反复段：第 ${mark.startId ? order.labelOf(mark.startId) : '?'}–${order.labelOf(mark.endId)} 小节`,
        })
      }
    } else {
      const regions: Array<[number, number, string]> = [
        [order.indexOf(mark.startId), order.indexOf(mark.firstStartId) - 1, `「${mark.name}」共同段（两遍都走）`],
        [order.indexOf(mark.firstStartId), order.indexOf(mark.firstEndId), `「${mark.name}」第一房（只第一遍）`],
        [order.indexOf(mark.secondStartId), order.indexOf(mark.secondEndId), `「${mark.name}」第二房（只第二遍）`],
      ]
      for (const [lo, hi, title] of regions) {
        if (lo < 0 || hi < 0 || lo > hi) continue
        for (let i = lo; i <= hi; i++) {
          add(state.measures[i].id, { markId: mark.id, color, title })
        }
      }
    }
  }
  return map
})

const selectedMeasure = computed(() =>
  state.selectedMeasureId
    ? state.measures.find((m) => m.id === state.selectedMeasureId) ?? null
    : null,
)

const selectedPositions = computed<number[]>(() => {
  if (!state.selectedMeasureId || !state.expansion) return []
  return state.expansion.positionsByMeasure[state.selectedMeasureId] ?? []
})

function contextOfPos(pos: number): string {
  const step = state.expansion?.steps[pos - 1]
  if (!step) return ''
  const ctx = step.frames.map((f) => frameShort(f)).join(' · ')
  return ctx || '记号外'
}

function jumpToOccurrence(pos: number): void {
  setActivePos(pos)
  document.getElementById('stepper-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}

// 从展开条/走步器请求定位时，把对应卡片滚动到滚动容器中部并闪烁。
watch(
  () => state.focusNonce,
  async () => {
    await nextTick()
    const container = scrollRef.value
    const id = state.focusMeasureId
    if (!container || !id) return
    const el = container.querySelector<HTMLElement>(`[data-measure-id="${CSS.escape(id)}"]`)
    if (!el) return
    const target = el.offsetLeft - container.clientWidth / 2 + el.offsetWidth / 2
    container.scrollTo({ left: Math.max(0, target), behavior: 'smooth' })
  },
)

function onOverlaySelectMark(id: string): void {
  selectMark(id)
  document.getElementById(`mark-row-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}
</script>

<template>
  <section class="panel score-panel" aria-labelledby="score-title">
    <header class="panel-head">
      <div>
        <h2 id="score-title">
          <span class="section-no">1</span>原谱小节
          <span class="head-count">{{ state.measures.length }} 节</span>
        </h2>
        <p class="panel-hint">
          点卡片选中可查它在展开顺序里的全部位置；双击编号可改名；拖卡片或用 ‹ › 移动，
          <strong>编号和记号引用始终跟着原小节</strong>。卡片上方的彩色括号就是每个记号管的段落。
        </p>
      </div>
      <button type="button" class="btn btn-primary" @click="addMeasure">＋ 添加小节</button>
    </header>

    <div
      class="score-scroll"
      ref="scrollRef"
      :class="{ 'is-picking-strip': !!state.picker }"
    >
      <div
        class="score-inner"
        :style="{ width: '100%', minWidth: `${contentWidth(state.measures.length) + 4}px` }"
      >
        <MarkOverlay
          :measures="state.measures"
          :marks="state.marks"
          :selected-mark-id="state.selectedMarkId"
          @select-mark="onOverlaySelectMark"
        />
        <div class="cards-row" :style="{ gap: `${CARD_GAP}px` }">
          <MeasureCard
            v-for="m in state.measures"
            :key="m.id"
            :measure="m"
            :selected="state.selectedMeasureId === m.id"
            :flash="state.flashMeasureId === m.id"
            :picking="!!state.picker"
            :memberships="membershipsByMeasure[m.id] ?? []"
            @click="handleCardClick"
            @move="moveMeasureBy"
            @remove="deleteMeasure"
            @rename="renameMeasure"
            @reorder="reorderMeasure"
          />
          <button type="button" class="add-card" @click="addMeasure" title="在末尾添加小节">
            <span class="add-plus">＋</span>
            <span>加小节</span>
          </button>
        </div>
      </div>
    </div>

    <div v-if="selectedMeasure" class="selection-bar" role="status">
      <div class="sel-main">
        <span class="sel-badge">小节 {{ selectedMeasure.label }}</span>
        <span class="sel-text">
          在展开顺序中出现 <strong>{{ selectedPositions.length }}</strong> 次
          <template v-if="selectedPositions.length">（点位置可跳到走步器）：</template>
        </span>
      </div>
      <div class="occ-list">
        <button
          v-for="p in selectedPositions"
          :key="p"
          type="button"
          class="occ-chip"
          :class="{ 'is-active': state.activePos === p }"
          @click="jumpToOccurrence(p)"
        >
          <b>#{{ p }}</b>
          <span class="occ-ctx">{{ contextOfPos(p) }}</span>
        </button>
        <button type="button" class="clear-sel" @click="state.selectedMeasureId = null">清除</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.score-panel {
  padding: 18px 20px 16px;
}
.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 12px;
}
.panel-head h2 {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 18px;
  margin: 0 0 4px;
  color: var(--ink);
}
.section-no {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff8f0;
  font-size: 14px;
  font-weight: 800;
  flex: none;
}
.head-count {
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  background: #f0e8d6;
  border-radius: 999px;
  padding: 2px 10px;
}
.panel-hint {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--muted);
  max-width: 760px;
}
.panel-hint strong {
  color: var(--ink);
}

.score-scroll {
  overflow-x: auto;
  overflow-y: hidden;
  padding: 4px 4px 14px;
  margin: 0 -4px;
  border-radius: 14px;
  scrollbar-width: thin;
  scrollbar-color: #d3c5a6 transparent;
}
.score-scroll.is-picking-strip {
  outline: 2px dashed rgba(180, 69, 47, 0.45);
  outline-offset: 2px;
}
.score-inner {
  display: block;
}
.cards-row {
  display: flex;
  align-items: stretch;
  padding-top: 2px;
}
.add-card {
  flex: none;
  width: 76px;
  min-height: 96px;
  border: 2px dashed #cdbd9c;
  border-radius: 12px;
  background: rgba(255, 253, 248, 0.6);
  color: #9a8a68;
  font-size: 12px;
  font-weight: 600;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.add-card:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: #fdf3ee;
}
.add-plus {
  font-size: 26px;
  line-height: 1;
}

.selection-bar {
  margin-top: 14px;
  padding: 12px 14px;
  border-radius: 12px;
  background: #f4efe2;
  border: 1px solid #e2d7bf;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sel-main {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--ink-soft);
}
.sel-badge {
  background: var(--ink);
  color: #fbf7ee;
  font-weight: 800;
  border-radius: 8px;
  padding: 3px 10px;
  font-family: var(--font-serif);
  font-size: 15px;
}
.sel-text strong {
  color: var(--accent);
  font-size: 15px;
}
.occ-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.occ-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: 1.5px solid #d8c9a8;
  background: #fffdf8;
  border-radius: 999px;
  padding: 4px 12px 4px 6px;
  cursor: pointer;
  font-size: 12px;
  color: var(--ink-soft);
  transition: all 0.12s ease;
}
.occ-chip b {
  background: #ece2cb;
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 12px;
  color: var(--ink);
}
.occ-chip:hover {
  border-color: var(--accent);
  transform: translateY(-1px);
}
.occ-chip.is-active {
  border-color: var(--accent);
  background: #fdeee8;
  box-shadow: 0 0 0 2px rgba(180, 69, 47, 0.15);
}
.occ-chip.is-active b {
  background: var(--accent);
  color: #fff;
}
.occ-ctx {
  color: var(--muted);
}
.clear-sel {
  border: none;
  background: none;
  color: var(--muted);
  font-size: 12px;
  text-decoration: underline;
  cursor: pointer;
  padding: 4px;
}
.clear-sel:hover {
  color: var(--accent);
}
</style>

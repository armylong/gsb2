<script setup lang="ts">
import { computed } from 'vue'
import { useStore } from '../store/useStore'
import { fmtRange } from '../domain/geometry'
import { colorForRun, inkForRun } from './colors'

const store = useStore()
const { state, boxCells, runById, selectSegment, selectBox } = store

const runIndex = (runId: string) => state.runs.findIndex((r) => r.id === runId)

const selectedSegId = computed(() => state.selectedSegmentId)
const selectedBoxId = computed(() => state.selectedBoxId)

function inQuery(from: number, to: number) {
  const q = state.lastQuery
  if (!q) return false
  return to >= q.from - 1e-9 && from <= q.to + 1e-9
}

function onKey(id: string, e: KeyboardEvent) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    selectSegment(id)
  }
}
</script>

<template>
  <section class="panel">
    <h2>岩芯箱格（按装入顺序编号；箭头为箱内排放方向）</h2>
    <div class="rack">
      <article
        v-for="box in state.boxes"
        :key="box.id"
        class="box-card"
        :class="{ selected: selectedBoxId === box.id }"
        @click="selectBox(box.id)"
      >
        <header class="box-head">
          <strong>{{ box.name }}</strong>
          <span class="tag">{{ box.direction === 'rtl' ? '从右往左装' : '从左往右装' }}</span>
          <span class="dir-arrow" :title="box.direction === 'rtl' ? '视觉排列方向：装入第 1 格在最右' : '视觉排列方向：装入第 1 格在最左'">
            <template v-if="box.direction === 'rtl'">← 视觉方向（第 1 格在右）</template>
            <template v-else>视觉方向（第 1 格在左） →</template>
          </span>
        </header>
        <!-- placedCells 已按视觉从左到右排好序：rtl 箱最左显示的是最大装入号 -->
        <div class="cells">
          <button
            v-for="cell in boxCells(box)"
            :key="cell.cellIndex"
            class="cell"
            :class="{
              filled: !!cell.segment,
              active: cell.segment && selectedSegId === cell.segment.id,
              queried: cell.segment && inQuery(cell.segment.from, cell.segment.to),
            }"
            :style="cell.segment
              ? {
                  background: colorForRun(runIndex(cell.segment.runId)),
                  color: inkForRun(runIndex(cell.segment.runId)),
                }
              : undefined"
            :disabled="!cell.segment"
            :aria-label="cell.segment
              ? `${box.name} 第 ${cell.cellIndex} 格，${runById(cell.segment.runId)?.name}，深度 ${fmtRange(cell.segment)}`
              : `${box.name} 第 ${cell.cellIndex} 格，空格`"
            @click.stop="cell.segment && selectSegment(cell.segment.id)"
            @keydown="cell.segment && onKey(cell.segment.id, $event)"
          >
            <span class="cell-no">№{{ cell.cellIndex }}</span>
            <template v-if="cell.segment">
              <span class="cell-id">{{ cell.segment.id }}{{ cell.segment.isReplacement ? ' 补' : '' }}</span>
              <span class="cell-depth">{{ cell.segment.from.toFixed(2) }}–{{ cell.segment.to.toFixed(2) }}</span>
            </template>
            <span v-else class="cell-empty">空格</span>
          </button>
        </div>
      </article>
    </div>
    <p class="muted" style="font-size: 12px; margin: 10px 0 0">
      色块颜色与左侧同回次泳道一致；№ 为装入序号。右往左箱在视觉上第 1 格位于最右，但编号不变。
    </p>
  </section>
</template>

<style scoped>
.rack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.box-card {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
  background: var(--surface-1);
  cursor: pointer;
}
.box-card.selected {
  border-color: var(--series-1);
  box-shadow: var(--focus-ring);
}
.box-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}
.dir-arrow {
  font-size: 12px;
  color: var(--text-muted);
}
.cells {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
  gap: 2px; /* 表面色间隔，替代描边 */
}
.cell {
  position: relative;
  min-height: 84px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text-secondary);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: 6px 4px;
  font-variant-numeric: tabular-nums;
}
.cell.filled:hover {
  filter: brightness(1.08);
}
.cell.active {
  outline: 2px solid var(--text-primary);
  outline-offset: 1px;
}
.cell.queried {
  box-shadow: inset 0 0 0 2px var(--surface-1), inset 0 0 0 4px var(--text-primary);
}
.cell:disabled {
  cursor: default;
  opacity: 1;
}
.cell-no {
  font-size: 10px;
  opacity: 0.75;
}
.cell-id {
  font-weight: 600;
  font-size: 13px;
}
.cell-depth {
  font-size: 11px;
}
.cell-empty {
  font-size: 12px;
  color: var(--text-muted);
}
</style>

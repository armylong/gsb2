<script setup lang="ts">
import { inject, computed } from 'vue'
import { readingOrder } from '../engine/engine'
import { STITCH_META } from '../engine/stitch'
import type { Cell, ExpandedRow } from '../engine/types'
import { STORE_KEY } from '../injection'

const store = inject(STORE_KEY)!

interface CellGroup {
  key: string
  label: string
  cells: Cell[]
  overflow: boolean
  missing: number
  repIndex: number
}

function groupsOf(row: ExpandedRow): CellGroup[] {
  const groups: CellGroup[] = []
  for (const cell of row.cells) {
    let key: string
    let label: string
    let repIndex = -1
    if (cell.segment === 'edge') {
      // 左右边针分两组
      const isLeft = groups.length === 0 || groups[groups.length - 1].repIndex !== -1
      key = isLeft ? 'edge-L' : 'edge-R'
      label = isLeft ? '左边针(只算一遍)' : '右边针(只算一遍)'
    } else {
      key = `rep-${cell.segment}`
      label = `花样第 ${cell.segment + 1} 份`
      repIndex = cell.segment
    }
    const last = groups[groups.length - 1]
    if (!last || last.key !== key) {
      const issue =
        cell.segment === 'edge'
          ? undefined
          : row.segmentIssues.find((i) => i.segment === cell.segment)
      groups.push({
        key,
        label,
        cells: [cell],
        overflow: issue?.overflow ?? false,
        missing: issue?.missing ?? 0,
        repIndex,
      })
    } else {
      last.cells.push(cell)
    }
  }
  return groups
}

function groupClass(g: CellGroup): string {
  if (g.repIndex === -1) return 'seg edge'
  return `seg ${g.repIndex % 2 === 0 ? 'rep-a' : 'rep-b'}${g.overflow ? ' overflow' : ''}`
}

/** 当前行按读法方向的格子序号(1 起) */
function orderMap(row: ExpandedRow): Map<string, number> {
  const map = new Map<string, number>()
  readingOrder(row).forEach((c, i) => map.set(c.key, i + 1))
  return map
}

const currentOrder = computed(() =>
  store.currentRow.value ? orderMap(store.currentRow.value) : new Map<string, number>(),
)

function isWalker(row: ExpandedRow, cell: Cell): boolean {
  return (
    store.walker.rowIndex === row.rowIndex &&
    store.currentCell.value?.key === cell.key
  )
}

function isReconfirm(cell: Cell): boolean {
  const spot = store.reconfirm.value
  return !!spot && spot.rowIndex === cell.rowIndex && spot.cell?.key === cell.key
}

function glyph(kind: Cell['stitch']['kind']): string {
  return STITCH_META[kind].glyph
}
</script>

<template>
  <div class="card">
    <div class="card-title">
      方格图
      <span class="tag">起针 {{ store.doc.value.castOn }} 针</span>
      <span class="tag">每侧边针 {{ store.doc.value.edge }} 针 · 只算一遍</span>
      <span class="tag">默认重复 {{ store.doc.value.repeat }} 份</span>
      <span v-if="store.viewOriginal.value" class="tag warn">正在回看原稿</span>
    </div>

    <div class="legend" style="margin-bottom: 14px">
      <div class="legend-item">
        <span class="legend-swatch" style="color: #4b6bfb">│</span> 下针
      </div>
      <div class="legend-item">
        <span class="legend-swatch" style="color: #7c8db5">─</span> 上针
      </div>
      <div class="legend-item">
        <span class="legend-swatch kind-INC" style="color: #16a34a; border-color: #16a34a; background: #e7f6ec">加</span>
        加一针(1 格吃 1 针吐 2 针)
      </div>
      <div class="legend-item">
        <span class="legend-swatch kind-DEC" style="color: #dc2626; border-color: #dc2626; background: #fdeaea">并</span>
        两针并一针(1 格吃 2 针吐 1 针)
      </div>
      <div class="legend-item">
        <span class="legend-swatch" style="outline: 2px dashed #dc2626">缺</span> 该份花样塞不下
      </div>
    </div>

    <div class="chart-scroll">
      <div
        v-for="row in store.rows.value"
        :key="row.source.id"
        :class="[
          'chart-row',
          {
            'is-current': store.walker.rowIndex === row.rowIndex,
            'is-progress': store.progress.value.rowIndex === row.rowIndex,
            'has-error': row.issues.some((i) => i.level === 'error'),
            'has-warning': row.issues.some((i) => i.level === 'warning'),
          },
        ]"
      >
        <div class="row-head">
          <div class="row-no">
            第 {{ row.rowIndex + 1 }} 行
            <span class="dir-arrow">{{ row.dir === 'ltr' ? '→' : '←' }}</span>
          </div>
          <div class="counts">
            {{ row.dir === 'ltr' ? '从左向右读' : '从右向左读' }}
          </div>
          <div class="counts">行前 {{ row.before }} → 行后 {{ row.after }}</div>
          <div class="counts">
            用 {{ row.needed }} · 剩 {{ Math.max(row.before - row.needed, 0) }}
          </div>
          <button
            class="ghost small no-print"
            style="padding: 0; color: var(--accent); text-align: left"
            @click="store.startTrial(row.source.id)"
          >
            ✎ 试改此行
          </button>
        </div>

        <div style="min-width: 0">
          <div class="cells">
            <div
              v-for="g in groupsOf(row)"
              :key="g.key"
              :class="groupClass(g)"
            >
              <span class="seg-label">
                {{ g.label }}
                <template v-if="g.overflow"> · 塞不下缺 {{ g.missing }} 针</template>
              </span>
              <button
                v-for="cell in g.cells"
                :key="cell.key"
                :class="[
                  'cell',
                  `kind-${cell.stitch.kind}`,
                  {
                    'is-walker': isWalker(row, cell),
                    'is-reconfirm': isReconfirm(cell),
                  },
                ]"
                :title="`${STITCH_META[cell.stitch.kind].label}: 吃第 ${cell.consumeStart}${
                  cell.consumeEnd > cell.consumeStart ? '–' + cell.consumeEnd : ''
                } 针`"
                @click="store.gotoCell(cell)"
              >
                <span
                  v-if="store.walker.rowIndex === row.rowIndex"
                  class="ord"
                >{{ currentOrder.get(cell.key) }}</span>
                <span class="glyph">{{ glyph(cell.stitch.kind) }}</span>
                <span class="small" style="font-size: 9px; color: var(--ink-faint); line-height: 1.1">
                  {{ cell.consumeStart }}<template v-if="cell.consumeEnd > cell.consumeStart">–{{ cell.consumeEnd }}</template>
                </span>
                <span v-if="cell.stitch.consumes === 2" class="eat-badge">吃2</span>
              </button>
            </div>
          </div>
          <div v-for="issue in row.issues" :key="issue.code" :class="['issue-line', issue.level]">
            {{ issue.level === 'error' ? '⛔' : '⚠️' }} {{ issue.message }}
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

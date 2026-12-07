<script setup lang="ts">
import { computed } from 'vue'
import type { DataCell, TableDef } from '../domain/types'
import { buildLayout, type Placement } from '../domain/layout'
import { analyzeCell } from '../domain/relations'
import { neighborCell } from './gridNavigation'

const props = defineProps<{
  table: TableDef
  selectedCellId?: string
  annotationEnabled: boolean
}>()

const emit = defineEmits<{
  (event: 'select', cellId: string): void
}>()

const layout = computed(() => buildLayout(props.table))

const rows = computed(() => {
  const buckets = new Map<number, Placement[]>()
  for (const p of layout.value.placements) {
    const list = buckets.get(p.row) ?? []
    list.push(p)
    buckets.set(p.row, list)
  }
  return Array.from({ length: layout.value.totalRows }, (_, r) =>
    (buckets.get(r) ?? []).slice().sort((a, b) => a.col - b.col),
  )
})

const headerRowList = computed(() => rows.value.slice(0, layout.value.headerRows))
const bodyRowList = computed(() => rows.value.slice(layout.value.headerRows))

const brokenIds = computed(() => {
  const ids = new Set<string>()
  for (const cell of props.table.cells) {
    if (analyzeCell(props.table, cell.id).broken) ids.add(cell.id)
  }
  return ids
})

const annotatedIds = computed(() => {
  const ids = new Set<string>()
  for (const [id, refs] of Object.entries(props.table.bindings)) {
    if (refs.length) ids.add(id)
  }
  return ids
})

function cellClass(p: Placement): (string | Record<string, boolean>)[] {
  const classes: (string | Record<string, boolean>)[] = ['grid-cell']
  if (p.kind === 'corner') classes.push('corner')
  if (p.kind === 'colHeader') classes.push('col-header')
  if (p.kind === 'rowHeader') classes.push('row-header')
  if (p.kind === 'data') {
    classes.push('data-cell')
    if (p.cell?.kind === 'note') classes.push('note-cell')
    if (p.cell) {
      classes.push({
        selected: props.selectedCellId === p.cell.id,
        broken: brokenIds.value.has(p.cell.id),
        annotated: annotatedIds.value.has(p.cell.id) && props.annotationEnabled,
      })
    }
  }
  if (p.header && p.header.mergedFrom) classes.push('merged-header')
  return classes
}

function ariaFor(cell: DataCell): string {
  const a = analyzeCell(props.table, cell.id)
  const issues = a.issues.length ? `；问题：${a.issues.map((i) => i.message).join('；')}` : ''
  const ambiguous = a.inferredAmbiguous && !a.hasExplicitRow ? '；推断出的标题有歧义' : ''
  const fallback = a.issues.length ? '；显式引用不可用，已回退到位置推断' : ''
  return `${a.reading}${issues}${ambiguous}${fallback}`
}

function focusCell(cell: DataCell): void {
  emit('select', cell.id)
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>(`[data-cell-id="${cell.id}"]`)?.focus()
  })
}

function onKeydown(event: KeyboardEvent, cell: DataCell): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    emit('select', cell.id)
    return
  }
  const dirMap: Record<string, 'left' | 'right' | 'up' | 'down'> = {
    ArrowLeft: 'left',
    ArrowRight: 'right',
    ArrowUp: 'up',
    ArrowDown: 'down',
  }
  const dir = dirMap[event.key]
  if (!dir) return
  event.preventDefault()
  const neighbor = neighborCell(props.table, cell, dir)
  if (neighbor) focusCell(neighbor)
}
</script>

<template>
  <div class="grid-scroll" role="region" aria-label="表格主体，可用方向键逐格浏览">
    <table
      class="stat-grid"
      role="grid"
      :aria-rowcount="layout.totalRows"
      :aria-colcount="layout.totalCols"
    >
      <thead>
        <tr v-for="(rowCells, rowIndex) in headerRowList" :key="`head-${rowIndex}`" role="row">
          <template v-for="p in rowCells" :key="`h-${p.kind}-${p.header?.id ?? 'corner'}`">
            <th
              v-if="p.kind === 'corner'"
              :class="cellClass(p)"
              :rowspan="p.rowSpan"
              :colspan="p.colSpan"
            >
              {{ p.text }}
            </th>
            <th
              v-else-if="p.kind === 'colHeader' && p.header"
              :class="cellClass(p)"
              :rowspan="p.rowSpan"
              :colspan="p.colSpan"
              scope="col"
              :data-header-id="p.header.id"
              :title="`列表头 · 第 ${p.header.level + 1} 层`"
            >
              {{ p.header.text }}
            </th>
            <th
              v-else-if="p.kind === 'rowHeader' && p.header"
              :class="cellClass(p)"
              :rowspan="p.rowSpan"
              :colspan="p.colSpan"
              scope="row"
              :data-header-id="p.header.id"
              :title="`行表头 · 第 ${p.header.level + 1} 层`"
            >
              {{ p.header.text }}
            </th>
          </template>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(rowCells, rowIndex) in bodyRowList" :key="`body-${rowIndex}`" role="row">
          <template v-for="p in rowCells" :key="`b-${p.kind}-${p.header?.id ?? p.cell?.id}`">
            <th
              v-if="p.kind === 'rowHeader' && p.header"
              :class="cellClass(p)"
              :rowspan="p.rowSpan"
              :colspan="p.colSpan"
              scope="row"
              :data-header-id="p.header.id"
              :title="`行表头 · 第 ${p.header.level + 1} 层`"
            >
              {{ p.header.text }}
            </th>
            <td
              v-else-if="p.kind === 'data' && p.cell"
              :class="cellClass(p)"
              role="gridcell"
              tabindex="0"
              :rowspan="p.rowSpan"
              :colspan="p.colSpan"
              :data-cell-id="p.cell.id"
              :aria-label="ariaFor(p.cell)"
              :aria-selected="props.selectedCellId === p.cell.id"
              @click="emit('select', p.cell.id)"
              @focus="emit('select', p.cell.id)"
              @keydown="onKeydown($event, p.cell)"
            >
              <span class="value">{{ p.cell.value }}</span>
              <span
                v-if="brokenIds.has(p.cell.id)"
                class="marker marker-broken"
                title="标题关联无法解析"
                aria-hidden="true"
                >!</span
              >
              <span
                v-else-if="annotatedIds.has(p.cell.id) && annotationEnabled"
                class="marker marker-link"
                title="有显式指定的标题"
                aria-hidden="true"
                >◆</span
              >
            </td>
          </template>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.grid-scroll {
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
  max-height: 70vh;
}
.stat-grid {
  border-collapse: separate;
  border-spacing: 0;
  width: 100%;
  font-size: 13px;
}
.grid-cell {
  border-right: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  padding: 6px 9px;
  text-align: center;
  vertical-align: middle;
  white-space: nowrap;
  background: var(--surface);
}
.corner {
  background: var(--surface-2);
  color: var(--muted);
  font-weight: 500;
  font-size: 11px;
  line-height: 1.4;
  white-space: normal;
  min-width: 92px;
  text-align: left;
}
.col-header {
  background: var(--col-head);
  color: var(--col-head-ink);
  font-weight: 600;
  position: sticky;
  top: 0;
  z-index: 2;
}
.row-header {
  background: var(--row-head);
  font-weight: 500;
  text-align: left;
  position: sticky;
  left: 0;
  z-index: 1;
}
.merged-header::after {
  content: ' ⧉';
  color: var(--muted);
  font-weight: 400;
  font-size: 10px;
}
.data-cell {
  cursor: pointer;
  position: relative;
  font-variant-numeric: tabular-nums;
}
.data-cell:hover {
  background: var(--hover);
}
.data-cell:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
  z-index: 3;
}
.data-cell.selected {
  background: var(--selected);
  box-shadow: inset 0 0 0 2px var(--focus);
  z-index: 3;
}
.data-cell.broken {
  background: var(--broken);
}
.data-cell.annotated {
  background: var(--annotated);
}
.data-cell.selected.annotated,
.data-cell.selected.broken {
  background: var(--selected);
}
.note-cell {
  font-style: italic;
  color: var(--note-ink);
}
.marker {
  position: absolute;
  top: 1px;
  right: 3px;
  font-size: 10px;
  line-height: 1;
}
.marker-broken {
  color: var(--danger);
  font-weight: 700;
}
.marker-link {
  color: var(--annotated-ink);
}
.value {
  display: inline-block;
}
</style>

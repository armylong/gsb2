<script setup lang="ts">
import { computed, ref } from 'vue'
import TableGrid from './components/TableGrid.vue'
import CellInspector from './components/CellInspector.vue'
import StructureEditor from './components/StructureEditor.vue'
import CellDiffPanel from './components/CellDiffPanel.vue'
import { sampleTables } from './domain/sample'
import { cloneTable, mergeHeaders, moveAxisGroup, splitHeader, validateTable } from './domain/tableUtils'
import { analyzeCell, diffTables, invalidatedBindings } from './domain/relations'
import { buildStandaloneHtml, downloadHtml } from './export/standalone'
import type { ChangeRecord, TableDef } from './domain/types'

interface HistoryEntry {
  table: TableDef
  changes: ChangeRecord[]
}

const tables = sampleTables
const initialTable = tables.find((t) => t.id === 'grouped') ?? tables[0]
const tableId = ref(initialTable.id)
const originalTable = ref<TableDef>(cloneTable(initialTable))

function freshTable(id: string): TableDef {
  const source = tables.find((t) => t.id === id) ?? tables[0]
  return cloneTable(source)
}

const currentTable = ref<TableDef>(freshTable(tableId.value))
const selectedCellId = ref<string | undefined>(
  currentTable.value.cells[0]?.id,
)
const annotationEnabled = ref(true)
const statusMessage = ref<{ tone: 'error' | 'ok'; text: string } | undefined>()
const history = ref<HistoryEntry[]>([])
const changes = ref<ChangeRecord[]>([])
const changeCounter = ref(0)

const diff = computed(() => diffTables(originalTable.value, currentTable.value))

// 始终对照「原表」重新计算，撤销或拆回后已恢复有效的引用会自动从提示里消失
const hints = computed(() => invalidatedBindings(originalTable.value, currentTable.value))

const brokenCells = computed(() =>
  currentTable.value.cells
    .map((cell) => ({ cell, analysis: analyzeCell(currentTable.value, cell.id) }))
    .filter((x) => x.analysis.broken),
)

function statusOf(id: string): { reading: string; broken: boolean } {
  const a = analyzeCell(currentTable.value, id)
  return { reading: a.reading, broken: a.broken }
}

function selectTable(id: string): void {
  tableId.value = id
  originalTable.value = freshTable(id)
  currentTable.value = freshTable(id)
  selectedCellId.value = currentTable.value.cells[0]?.id
  history.value = []
  changes.value = []
  statusMessage.value = undefined
}

function pushHistory(): void {
  history.value.push({
    table: cloneTable(currentTable.value),
    changes: changes.value.slice(),
  })
}

function commit(
  next: TableDef,
  summary: string,
  detail: string,
): void {
  const before = currentTable.value
  const invalidated = invalidatedBindings(before, next)
  pushHistory()
  changeCounter.value += 1
  changes.value = [
    {
      id: changeCounter.value,
      summary,
      detail,
      invalidated,
      createdAt: Date.now(),
    },
    ...changes.value,
  ]
  currentTable.value = next
  const structural = validateTable(next)
  if (structural.length) {
    statusMessage.value = { tone: 'error', text: structural[0] }
  } else {
    statusMessage.value = {
      tone: 'ok',
      text: `${summary}。当前结构：${next.rowHeaders.length} 个行表头、${next.colHeaders.length} 个列表头。`,
    }
  }
  // 选中格若仍然存在则保留，否则退到第一个格
  if (!next.cells.some((c) => c.id === selectedCellId.value)) {
    selectedCellId.value = next.cells[0]?.id
  }
}

function onMoveGroup(axis: 'row' | 'col', groupId: string, anchorId?: string): void {
  const result = moveAxisGroup(currentTable.value, axis, groupId, anchorId)
  if (!result.ok) {
    statusMessage.value = { tone: 'error', text: result.error }
    return
  }
  commit(
    result.value,
    `移动${axis === 'col' ? '列' : '行'}分组`,
    `整组移动了 ${groupId}${anchorId ? `，移到 ${anchorId} 之前` : '，移到末尾'}`,
  )
}

function onMerge(headerIds: string[], text: string): void {
  const result = mergeHeaders(currentTable.value, headerIds, text)
  if (!result.ok) {
    statusMessage.value = { tone: 'error', text: result.error }
    return
  }
  commit(result.value, `合并表头「${text}」`, `把 ${headerIds.length} 个表头合并为「${text}」`)
}

function onSplit(headerId: string): void {
  const result = splitHeader(currentTable.value, headerId)
  if (!result.ok) {
    statusMessage.value = { tone: 'error', text: result.error }
    return
  }
  commit(result.value, '拆回表头', `把合并头 ${headerId} 拆回原始分块`)
}

function onUndo(): void {
  const entry = history.value.pop()
  if (!entry) return
  currentTable.value = entry.table
  changes.value = entry.changes
  statusMessage.value = { tone: 'ok', text: '已撤销上一步结构改动。' }
  if (!currentTable.value.cells.some((c) => c.id === selectedCellId.value)) {
    selectedCellId.value = currentTable.value.cells[0]?.id
  }
}

function onBindings(cellId: string, refs: { headerId: string }[]): void {
  const next = cloneTable(currentTable.value)
  if (refs.length) next.bindings[cellId] = refs
  else delete next.bindings[cellId]
  pushHistory()
  currentTable.value = next
  const reading = analyzeCell(next, cellId)
  statusMessage.value = reading.issues.length
    ? { tone: 'error', text: `${refs.length} 条显式关联中有 ${reading.issues.length} 条无法解析。` }
    : { tone: 'ok', text: `已更新本格的显式关联（${refs.length} 条）。` }
}

function onExport(): void {
  const html = buildStandaloneHtml(currentTable.value)
  const filename = `${currentTable.value.id}-heading-inspector.html`
  downloadHtml(filename, html)
  const broken = brokenCells.value.length
  statusMessage.value = broken
    ? {
        tone: 'error',
        text: `已导出 ${filename}；其中 ${broken} 个数据格的关联无法解析，已在页面顶部列出。`,
      }
    : { tone: 'ok', text: `已导出 ${filename}，所有数据格关联均可解析。` }
}

function focusFromDiff(cellId: string): void {
  if (!currentTable.value.cells.some((c) => c.id === cellId)) {
    statusMessage.value = { tone: 'error', text: '该数据格在当前结构中已不存在。' }
    return
  }
  selectedCellId.value = cellId
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>(`[data-cell-id="${cellId}"]`)?.focus()
    document.querySelector<HTMLElement>('.inspector')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  })
}

const selectedAnalysis = computed(() =>
  selectedCellId.value ? analyzeCell(currentTable.value, selectedCellId.value) : undefined,
)
const selectedStatus = computed(() =>
  selectedCellId.value ? statusOf(selectedCellId.value) : undefined,
)
</script>

<template>
  <div class="app">
    <header class="app-head">
      <div class="head-copy">
        <h1>统计表标题关系核查器</h1>
        <p>
          点选数据格，马上看出它应该跟哪些行标题、列标题一起读。表格是真实的 HTML 表格：合并表头用
          rowspan / colspan 表达，方向键可逐格核查。
        </p>
      </div>
      <div class="head-controls">
        <label class="table-picker">
          <span>样例表</span>
          <select v-model="tableId" data-test="table-select" @change="selectTable(tableId)">
            <option v-for="t in tables" :key="t.id" :value="t.id">{{ t.title }}</option>
          </select>
        </label>
        <label class="toggle">
          <input v-model="annotationEnabled" type="checkbox" />
          <span>显示显式关联标记</span>
        </label>
      </div>
    </header>

    <p class="sample-note">{{ currentTable.note }}</p>

    <div v-if="statusMessage" class="status-bar" :class="statusMessage.tone" data-test-status>
      {{ statusMessage.text }}
    </div>

    <main class="workbench">
      <section class="grid-area">
        <div class="grid-toolbar">
          <div class="titles">
            <h2>{{ currentTable.title }}</h2>
            <p class="muted">
              {{ currentTable.rowLevelLabels.join(' → ') }} · {{ currentTable.colLevelLabels.join(' → ') }}
              <span class="sep">|</span>
              点格子查看读法，方向键逐格移动，Tab 依次核查
            </p>
          </div>
          <div class="grid-badges">
            <span class="badge ok-badge">可解析 {{ currentTable.cells.length - brokenCells.length }}</span>
            <span class="badge broken-badge">有问题 {{ brokenCells.length }}</span>
          </div>
        </div>
        <TableGrid
          :table="currentTable"
          :selected-cell-id="selectedCellId"
          :annotation-enabled="annotationEnabled"
          @select="selectedCellId = $event"
        />
        <p v-if="selectedStatus" class="grid-footer">
          当前格读法：<strong>{{ selectedStatus.reading }}</strong>
          <span v-if="selectedAnalysis?.hasExplicit" class="inline-tag">含显式关联</span>
          <span v-if="selectedStatus.broken" class="inline-tag danger">关联无法解析</span>
        </p>
      </section>

      <CellInspector
        :table="currentTable"
        :selected-cell-id="selectedCellId"
        :invalidated-hints="hints"
        @update:bindings="onBindings"
      />
    </main>

    <div class="lower">
      <StructureEditor
        :table="currentTable"
        :selected-cell-id="selectedCellId"
        :changes="changes"
        @move-group="onMoveGroup"
        @merge="onMerge"
        @split="onSplit"
        @undo="onUndo"
        @export="onExport"
      />
      <CellDiffPanel :diff="diff" @focus-cell="focusFromDiff" />
    </div>

    <section v-if="brokenCells.length" class="broken-summary" aria-label="无法解析的关联">
      <header>
        <h2>无法解析的关联（{{ brokenCells.length }}）</h2>
        <p class="muted">
          这些数据格仍可继续核查；其余数据格的关联不受影响。点击可跳到对应格。
        </p>
      </header>
      <ul>
        <li v-for="item in brokenCells" :key="`broken-${item.cell.id}`">
          <button class="link" type="button" :data-broken-cell="item.cell.id" @click="focusFromDiff(item.cell.id)">
            第 {{ item.cell.row + 1 }} 行第 {{ item.cell.col + 1 }} 列 · {{ item.cell.value }} · {{ item.analysis.reading }}
          </button>
          <span class="broken-reason">
            {{
              item.analysis.issues.length
                ? item.analysis.issues.map((i) => i.message).join('；')
                : '推断出的标题有歧义（本格跨度覆盖多个同级标题）'
            }}
          </span>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.app {
  max-width: 1440px;
  margin: 0 auto;
  padding: 22px 26px 64px;
}
.app-head {
  display: flex;
  justify-content: space-between;
  gap: 20px;
  align-items: flex-start;
}
.head-copy h1 {
  font-size: 23px;
  margin: 0 0 4px;
}
.head-copy p {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  max-width: 70ch;
  line-height: 1.6;
}
.head-controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: none;
  font-size: 12px;
}
.table-picker {
  display: flex;
  flex-direction: column;
  gap: 3px;
  color: var(--muted);
}
select {
  font: inherit;
  padding: 5px 7px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--surface);
  color: var(--ink);
  min-width: 260px;
}
.toggle {
  display: flex;
  gap: 6px;
  align-items: center;
  color: var(--muted);
}
.sample-note {
  margin: 14px 0 0;
  font-size: 12px;
  color: var(--muted);
  background: var(--surface-2);
  border-radius: 6px;
  padding: 8px 12px;
  line-height: 1.6;
}
.status-bar {
  margin-top: 10px;
  border-radius: 6px;
  padding: 7px 11px;
  font-size: 12px;
}
.status-bar.ok {
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  color: #166534;
}
.status-bar.error {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
}
.workbench {
  margin-top: 16px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 390px;
  gap: 18px;
  align-items: start;
}
.grid-area {
  min-width: 0;
}
.grid-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  margin-bottom: 8px;
  gap: 12px;
}
.titles h2 {
  font-size: 16px;
  margin: 0;
}
.titles p {
  margin: 2px 0 0;
  font-size: 12px;
}
.sep {
  margin: 0 4px;
  color: #cbd2d9;
}
.grid-badges {
  display: flex;
  gap: 5px;
  flex: none;
}
.badge {
  font-size: 11px;
  border-radius: 10px;
  padding: 2px 8px;
}
.ok-badge {
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  color: #166534;
}
.broken-badge {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
}
.grid-footer {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--muted);
}
.grid-footer strong {
  color: var(--ink);
}
.inline-tag {
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 11px;
  background: #e0e7ff;
  color: #3730a3;
}
.inline-tag.danger {
  background: #fef2f2;
  color: #991b1b;
}
.lower {
  margin-top: 22px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr);
  gap: 18px;
  align-items: start;
}
.broken-summary {
  margin-top: 22px;
  border: 1px solid #fecaca;
  background: #fff;
  border-radius: 8px;
  padding: 12px 16px;
}
.broken-summary h2 {
  font-size: 14px;
  margin: 0;
  color: #991b1b;
}
.broken-summary p {
  margin: 2px 0 0;
  font-size: 12px;
}
.broken-summary ul {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.broken-summary li {
  display: flex;
  flex-direction: column;
  gap: 1px;
  border-left: 3px solid #dc2626;
  background: #fef2f2;
  border-radius: 4px;
  padding: 5px 9px;
}
.link {
  font: inherit;
  font-size: 12px;
  text-align: left;
  border: none;
  background: none;
  padding: 0;
  color: #1d4ed8;
  cursor: pointer;
  text-decoration: underline;
}
.broken-reason {
  font-size: 11px;
  color: #9a3412;
}
.muted {
  color: var(--muted);
}
</style>

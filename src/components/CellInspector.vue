<script setup lang="ts">
import { computed, ref } from 'vue'
import type { DataCell, TableDef } from '../domain/types'
import { analyzeCell } from '../domain/relations'
import { describeHeader, findCell, findHeader, headersOf, locationOf } from '../domain/tableUtils'

const props = defineProps<{
  table: TableDef
  selectedCellId?: string
  invalidatedHints: {
    cellId: string
    cellReading: string
    headerId: string
    headerText: string
  }[]
}>()

const emit = defineEmits<{
  (event: 'update:bindings', cellId: string, refs: { headerId: string }[]): void
}>()

const analysis = computed(() =>
  props.selectedCellId ? analyzeCell(props.table, props.selectedCellId) : undefined,
)

const selectedCell = computed<DataCell | undefined>(() =>
  props.selectedCellId ? findCell(props.table, props.selectedCellId) : undefined,
)

const refs = computed(() =>
  props.selectedCellId ? props.table.bindings[props.selectedCellId] ?? [] : [],
)

const addValue = ref('')
const addError = ref('')

const rowHeaders = computed(() =>
  headersOf(props.table, 'row')
    .slice()
    .sort((a, b) => a.level - b.level || a.start - b.start),
)
const colHeaders = computed(() =>
  headersOf(props.table, 'col')
    .slice()
    .sort((a, b) => a.level - b.level || a.start - b.start),
)

function resolveText(headerId: string): string {
  const h = findHeader(props.table, headerId)
  if (h) return `「${h.text}」${locationOf(h)}`
  const c = findCell(props.table, headerId)
  if (c) return `数据格「${c.value}」`
  return '（找不到）'
}

function statusLabel(status: string): string {
  switch (status) {
    case 'missing':
      return '缺失引用'
    case 'duplicate':
      return '重复引用'
    case 'data-cell':
      return '指向数字格'
    case 'out-of-range':
      return '范围失效'
    default:
      return '有效'
  }
}

const hintForCell = computed(() =>
  props.invalidatedHints.filter((h) => h.cellId === props.selectedCellId),
)

function addRef(): void {
  if (!props.selectedCellId) return
  const id = addValue.value.trim()
  if (!id) {
    addError.value = '请选择或输入一个标题 id'
    return
  }
  const existing: { headerId: string }[] = refs.value.map((r) => ({ headerId: r.headerId }))
  const next = [...existing, { headerId: id }]
  addError.value = ''
  addValue.value = ''
  emit('update:bindings', props.selectedCellId, next)
}

function removeRef(index: number): void {
  if (!props.selectedCellId) return
  const next = refs.value.slice()
  next.splice(index, 1)
  emit('update:bindings', props.selectedCellId, next)
}

function clearRefs(): void {
  if (!props.selectedCellId) return
  emit('update:bindings', props.selectedCellId, [])
}

function useSuggested(): void {
  if (!props.selectedCellId || !analysis.value) return
  const suggested = [...analysis.value.inferredRow, ...analysis.value.inferredCol]
    .filter((h, i, arr) => arr.findIndex((x) => x.id === h.id) === i)
    .map((h) => ({ headerId: h.id }))
  emit('update:bindings', props.selectedCellId, suggested)
}

const quickOptions = computed(() => {
  if (!analysis.value) return [] as { id: string; text: string; note: string }[]
  const list: { id: string; text: string; note: string }[] = []
  const related = [...analysis.value.inferredRow, ...analysis.value.inferredCol]
  for (const h of related) {
    if (list.some((x) => x.id === h.id)) continue
    list.push({ id: h.id, text: h.text, note: `本格推断命中 · ${locationOf(h)}` })
  }
  const duplicateTexts = (axis: 'row' | 'col') => {
    const all = headersOf(props.table, axis)
    const texts = new Map<string, number>()
    for (const h of all) texts.set(h.text, (texts.get(h.text) ?? 0) + 1)
    return texts
  }
  const rowDup = duplicateTexts('row')
  const colDup = duplicateTexts('col')
  for (const axis of ['row', 'col'] as const) {
    const dupMap = axis === 'row' ? rowDup : colDup
    for (const h of headersOf(props.table, axis)) {
      if (list.some((x) => x.id === h.id)) continue
      if ((dupMap.get(h.text) ?? 0) > 1) {
        list.push({
          id: h.id,
          text: h.text,
          note: `同名标题，可用于区分 · ${locationOf(h)}`,
        })
      }
    }
  }
  return list
})

const allHeaders = computed(() => [
  ...rowHeaders.value.map((h) => ({ axis: '行' as const, id: h.id, text: h.text, location: locationOf(h) })),
  ...colHeaders.value.map((h) => ({ axis: '列' as const, id: h.id, text: h.text, location: locationOf(h) })),
])

const readingBreakdown = computed(() => {
  if (!analysis.value) return undefined
  return {
    row: analysis.value.effectiveRow,
    col: analysis.value.effectiveCol,
  }
})
</script>

<template>
  <aside class="inspector" aria-label="标题来源与显式关联">
    <div v-if="!selectedCell || !analysis" class="empty-state">
      <p>点选一个数据格，查看它的完整读法与标题来源。</p>
      <p class="muted">也可以用 Tab 进入表格，再用方向键逐格核查。</p>
    </div>

    <template v-else>
      <header class="inspector-head">
        <div>
          <h2>本格读法</h2>
          <p class="coordinates">
            第 {{ selectedCell.row + 1 }}–{{ selectedCell.row + selectedCell.rowSpan }} 行 ·
            第 {{ selectedCell.col + 1 }}–{{ selectedCell.col + selectedCell.colSpan }} 列
            <span v-if="selectedCell.kind === 'note'" class="tag note-tag">备注格</span>
            <span v-if="selectedCell.rowSpan > 1 || selectedCell.colSpan > 1" class="tag span-tag">
              跨 {{ selectedCell.rowSpan }} 行 / {{ selectedCell.colSpan }} 列
            </span>
          </p>
        </div>
        <span class="reading-badge" :class="analysis.hasExplicit ? 'explicit' : 'inferred'">
          {{ analysis.hasExplicit ? '含显式关联' : '全部推断' }}
        </span>
      </header>

      <div class="reading-box" data-test-reading>
        <span class="reading-cell-value">{{ selectedCell.value }}</span>
        <span class="reading-equals">＝</span>
        <span class="reading-text">{{ analysis.reading }}</span>
      </div>

      <section class="block">
        <h3>标题取自哪里</h3>
        <div v-if="readingBreakdown" class="source-columns">
          <div class="source-col">
            <h4>行标题<span class="axis-note">（校区 → 班级）</span></h4>
            <ul>
              <li v-for="h in readingBreakdown.row" :key="`src-r-${h.id}`" :data-source-header="h.id">
                <span class="source-text">{{ h.text }}</span>
                <span class="source-loc">{{ describeHeader(table, h) }}</span>
                <span class="source-id">{{ h.id }}</span>
              </li>
              <li v-if="!readingBreakdown.row.length" class="muted">（无）</li>
            </ul>
            <p v-if="!analysis.hasExplicitRow" class="source-kicker">
              {{ analysis.requestedRow ? '显式引用不可用，回退到位置推断' : '按位置推断' }}
            </p>
            <p v-else class="source-kicker explicit-kicker">按显式关联</p>
          </div>
          <div class="source-col">
            <h4>列标题<span class="axis-note">（月份 → 计量方式）</span></h4>
            <ul>
              <li v-for="h in readingBreakdown.col" :key="`src-c-${h.id}`" :data-source-header="h.id">
                <span class="source-text">{{ h.text }}</span>
                <span class="source-loc">{{ describeHeader(table, h) }}</span>
                <span class="source-id">{{ h.id }}</span>
              </li>
              <li v-if="!readingBreakdown.col.length" class="muted">（无）</li>
            </ul>
            <p v-if="!analysis.hasExplicitCol" class="source-kicker">
              {{ analysis.requestedCol ? '显式引用不可用，回退到位置推断' : '按位置推断' }}
            </p>
            <p v-else class="source-kicker explicit-kicker">按显式关联</p>
          </div>
        </div>
      </section>

      <section v-if="analysis.inferredAmbiguous" class="block">
        <h3>推断提示</h3>
        <div class="alert warn" data-test-ambiguous>
          本格跨度覆盖多个同级标题，按位置推断会产生歧义（如小计或跨列备注）。请显式指定要关联的标题。
        </div>
        <button class="btn small" type="button" data-action="use-suggested" @click="useSuggested">
          用当前推断的标题建立显式关联
        </button>
      </section>

      <section class="block">
        <h3>显式关联<span class="muted">（可覆盖推断）</span></h3>
        <ul class="ref-list">
          <li
            v-for="(resolution, index) in analysis.explicitResolutions"
            :key="`ref-${index}`"
            class="ref-item"
            :class="`status-${resolution.status}`"
            :data-ref-status="resolution.status"
          >
            <span class="ref-index">{{ index + 1 }}</span>
            <span class="ref-text">{{ resolveText(resolution.ref.headerId) }}</span>
            <span class="ref-status">{{ statusLabel(resolution.status) }}</span>
            <span v-if="resolution.status === 'ok' && resolution.header" class="ref-detail">
              {{ describeHeader(table, resolution.header) }}
            </span>
            <span v-else class="ref-detail">{{ resolution.message }}</span>
            <button class="btn tiny" type="button" @click="removeRef(index)">移除</button>
          </li>
          <li v-if="!analysis.explicitResolutions.length" class="muted empty-ref">未指定，全部按位置推断</li>
        </ul>

        <div class="ref-editor">
          <label class="field">
            <span>引用一个标题</span>
            <select v-model="addValue" data-test-ref-select>
              <option value="">选择标题…</option>
              <option v-for="opt in quickOptions" :key="`quick-${opt.id}`" :value="opt.id">
                {{ opt.text }} — {{ opt.note }}
              </option>
              <option v-for="h in allHeaders" :key="`all-${h.id}`" :value="h.id">
                [{{ h.axis }}] {{ h.text }} — {{ h.location }}
              </option>
            </select>
          </label>
          <div class="ref-actions">
            <button class="btn primary small" type="button" data-action="add-ref" @click="addRef">添加引用</button>
            <button class="btn small" type="button" :disabled="!analysis.explicitResolutions.length" @click="clearRefs">
              清空显式关联
            </button>
          </div>
          <p v-if="addError" class="alert warn">{{ addError }}</p>
        </div>

        <div v-if="analysis.issues.length" class="issue-list">
          <div
            v-for="issue in analysis.issues"
            :key="`issue-${issue.refIndex}`"
            class="alert"
            :class="`issue-${issue.code}`"
            :data-issue-code="issue.code"
          >
            <strong>{{ statusLabel(issue.code) }}：</strong>
            {{ issue.message }}
          </div>
        </div>
      </section>

      <section v-if="hintForCell.length" class="block">
        <h3>结构改动影响</h3>
        <div v-for="hint in hintForCell" :key="`${hint.cellId}-${hint.headerId}`" class="alert warn">
          改动后，标题「{{ hint.headerText }}」不再覆盖本格，原先的显式引用已失效。原读法：{{ hint.cellReading }}
        </div>
      </section>

      <section v-if="selectedCell.rowSpan > 1 || selectedCell.colSpan > 1" class="block">
        <h3>跨度说明</h3>
        <p class="muted">
          本格覆盖
          <template v-if="selectedCell.rowSpan > 1">
            第 {{ selectedCell.row + 1 }}–{{ selectedCell.row + selectedCell.rowSpan }} 行
          </template>
          <template v-if="selectedCell.rowSpan > 1 && selectedCell.colSpan > 1">、</template>
          <template v-if="selectedCell.colSpan > 1">
            第 {{ selectedCell.col + 1 }}–{{ selectedCell.col + selectedCell.colSpan }} 列
          </template>
          。按位置会命中多个标题，所以默认给出多行读法；如只需某几个标题，用上面的显式关联收窄。
        </p>
      </section>
    </template>
  </aside>
</template>

<style scoped>
.inspector {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
  padding: 14px 16px;
  font-size: 13px;
  line-height: 1.55;
  overflow-y: auto;
  max-height: 70vh;
}
.empty-state {
  color: var(--muted);
  padding: 24px 8px;
}
.inspector-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
}
h2 {
  font-size: 15px;
  margin: 0;
}
.coordinates {
  color: var(--muted);
  margin: 2px 0 0;
  font-size: 12px;
}
.tag {
  display: inline-block;
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 3px;
  font-size: 11px;
}
.note-tag {
  background: #fef3c7;
  color: #92400e;
}
.span-tag {
  background: #ede9fe;
  color: #5b21b6;
}
.reading-badge {
  flex: none;
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 10px;
}
.reading-badge.inferred {
  background: #dcfce7;
  color: #166534;
}
.reading-badge.explicit {
  background: #e0e7ff;
  color: #3730a3;
}
.reading-box {
  margin: 10px 0 4px;
  background: #eff6ff;
  border-left: 3px solid #2563eb;
  border-radius: 4px;
  padding: 9px 11px;
  font-size: 14px;
  display: flex;
  gap: 7px;
  align-items: baseline;
}
.reading-cell-value {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.reading-equals {
  color: var(--muted);
}
.reading-text {
  font-weight: 600;
}
.block {
  margin-top: 16px;
  border-top: 1px solid var(--line);
  padding-top: 12px;
}
h3 {
  font-size: 12px;
  letter-spacing: 0.05em;
  color: var(--muted);
  margin: 0 0 8px;
  text-transform: uppercase;
}
.source-columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
h4 {
  margin: 0 0 5px;
  font-size: 12px;
  color: var(--ink);
}
.axis-note {
  color: var(--muted);
  font-weight: 400;
  font-size: 11px;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
.source-col li {
  border: 1px solid var(--line);
  border-radius: 5px;
  padding: 5px 7px;
  margin-bottom: 5px;
  background: #f8fafc;
}
.source-text {
  display: block;
  font-weight: 600;
}
.source-loc {
  display: block;
  font-size: 11px;
  color: var(--muted);
  white-space: normal;
}
.source-id {
  display: block;
  font-size: 10px;
  color: #94a3b8;
  font-family: ui-monospace, monospace;
}
.source-kicker {
  font-size: 11px;
  color: var(--muted);
  margin: 2px 0 0;
}
.explicit-kicker {
  color: #4338ca;
}
.ref-list {
  margin-bottom: 8px;
}
.ref-item {
  display: grid;
  grid-template-columns: auto 1fr auto;
  gap: 2px 8px;
  align-items: center;
  border: 1px solid var(--line);
  border-left-width: 3px;
  border-radius: 5px;
  padding: 5px 7px;
  margin-bottom: 6px;
}
.status-ok {
  border-left-color: #16a34a;
}
.status-missing {
  border-left-color: #dc2626;
  background: #fef2f2;
}
.status-duplicate {
  border-left-color: #d97706;
  background: #fffbeb;
}
.status-data-cell {
  border-left-color: #9333ea;
  background: #faf5ff;
}
.status-out-of-range {
  border-left-color: #0891b2;
  background: #ecfeff;
}
.ref-index {
  font-size: 10px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.ref-text {
  font-weight: 600;
  white-space: normal;
}
.ref-status {
  font-size: 11px;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--surface-2);
}
.ref-detail {
  grid-column: 2 / 3;
  font-size: 11px;
  color: var(--muted);
  white-space: normal;
}
.empty-ref {
  padding: 4px 0;
}
.ref-editor {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
  color: var(--muted);
}
select {
  font: inherit;
  padding: 5px 6px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--surface);
  color: var(--ink);
  width: 100%;
}
.ref-actions {
  display: flex;
  gap: 6px;
}
.btn {
  font: inherit;
  font-size: 12px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink);
  border-radius: 5px;
  padding: 4px 10px;
  cursor: pointer;
}
.btn:hover {
  background: var(--hover);
}
.btn.primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #fff;
}
.btn.primary:hover {
  background: #1d4ed8;
}
.btn.small {
  padding: 3px 9px;
}
.btn.tiny {
  padding: 1px 6px;
  font-size: 11px;
}
.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.alert {
  border-radius: 5px;
  padding: 6px 8px;
  font-size: 12px;
  white-space: normal;
}
.warn {
  background: #fffbeb;
  border: 1px solid #fde68a;
  color: #92400e;
}
.issue-missing {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
}
.issue-duplicate {
  background: #fff7ed;
  border: 1px solid #fed7aa;
  color: #9a3412;
}
.issue-data-cell {
  background: #faf5ff;
  border: 1px solid #e9d5ff;
  color: #6b21a8;
}
.issue-out-of-range {
  background: #ecfeff;
  border: 1px solid #a5f3fc;
  color: #155e75;
}
.issue-list {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.muted {
  color: var(--muted);
}
</style>

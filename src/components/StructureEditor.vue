<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ChangeRecord, TableDef } from '../domain/types'
import { headersOf } from '../domain/tableUtils'

const props = defineProps<{
  table: TableDef
  selectedCellId?: string
  changes: ChangeRecord[]
}>()

const emit = defineEmits<{
  (event: 'move-group', axis: 'row' | 'col', groupId: string, anchorId?: string): void
  (event: 'merge', headerIds: string[], text: string): void
  (event: 'split', headerId: string): void
  (event: 'undo'): void
  (event: 'export'): void
}>()

const axis = ref<'col' | 'row'>('col')
const groupId = ref('')
const anchorId = ref('')
const mergeAxis = ref<'col' | 'row'>('col')
const mergeIds = ref<string[]>([])
const mergeText = ref('')
const mergeError = ref('')
const feedback = ref<{ tone: 'ok' | 'error'; text: string } | undefined>()

function sortedHeaders(a: 'row' | 'col') {
  return headersOf(props.table, a)
    .slice()
    .sort((x, y) => x.start - y.start || x.level - y.level)
}

const headers = computed(() => sortedHeaders(axis.value))
const mergeHeadersList = computed(() => sortedHeaders(mergeAxis.value))

const selectedGroup = computed(() => headers.value.find((h) => h.id === groupId.value))

function isAnchorDisabled(h: { id: string; start: number; span: number }): boolean {
  const group = selectedGroup.value
  if (!group) return false
  return h.start >= group.start && h.start < group.start + group.span
}

function levelBadge(level: number): string {
  return `L${level + 1}`
}

function doMove(): void {
  feedback.value = undefined
  if (!groupId.value) {
    feedback.value = { tone: 'error', text: '请先选择要移动的分组' }
    return
  }
  emit('move-group', axis.value, groupId.value, anchorId.value || undefined)
}

function toggleMerge(id: string): void {
  const index = mergeIds.value.indexOf(id)
  if (index >= 0) mergeIds.value.splice(index, 1)
  else mergeIds.value.push(id)
}

function doMerge(): void {
  mergeError.value = ''
  if (mergeIds.value.length < 2) {
    mergeError.value = '至少选中两个同一层级的表头'
    return
  }
  if (!mergeText.value.trim()) {
    mergeError.value = '请填写合并后的标题'
    return
  }
  emit('merge', mergeIds.value.slice(), mergeText.value)
}

function doSplit(id: string): void {
  emit('split', id)
}

function resetSelection(): void {
  mergeIds.value = []
  mergeText.value = ''
  mergeError.value = ''
}

function switchAxis(next: 'col' | 'row'): void {
  axis.value = next
  groupId.value = ''
  anchorId.value = ''
}

function switchMergeAxis(next: 'col' | 'row'): void {
  mergeAxis.value = next
  mergeIds.value = []
  mergeText.value = ''
  mergeError.value = ''
}

const lastChange = computed(() => props.changes[0])
</script>

<template>
  <section class="struct-panel" aria-label="结构编辑">
    <header class="panel-head">
      <div>
        <h2>在副本里改结构</h2>
        <p class="muted">移动整组列 / 行，或合并、拆回一块表头。核查区域会按新结构实时更新。</p>
      </div>
      <div class="head-actions">
        <button
          class="btn small"
          type="button"
          :disabled="!props.changes.length"
          data-action="undo"
          @click="emit('undo')"
        >
          撤销上一步
        </button>
        <button class="btn primary small" type="button" data-action="export" @click="emit('export')">
          导出独立网页
        </button>
      </div>
    </header>

    <div class="struct-body">
      <div class="struct-column">
        <h3>移动一组列 / 行</h3>
        <label class="field">
          <span>方向</span>
          <select :value="axis" data-test="move-axis" @change="switchAxis(($event.target as HTMLSelectElement).value as 'col' | 'row')">
            <option value="col">列</option>
            <option value="row">行</option>
          </select>
        </label>
        <label class="field">
          <span>要移动的分组</span>
          <select v-model="groupId" data-test="group-select">
            <option value="">选择表头…</option>
            <option v-for="h in headers" :key="`g-${h.id}`" :value="h.id">
              {{ levelBadge(h.level) }} {{ h.text }}（第 {{ h.start + 1 }}–{{ h.start + h.span }}
              {{ axis === 'col' ? '列' : '行' }}）
            </option>
          </select>
        </label>
        <label class="field">
          <span>移到哪个表头之前（留空 = 末尾）</span>
          <select v-model="anchorId" data-test="anchor-select">
            <option value="">末尾</option>
            <option v-for="h in headers" :key="`a-${h.id}`" :value="h.id" :disabled="isAnchorDisabled(h)">
              {{ levelBadge(h.level) }} {{ h.text }}
            </option>
          </select>
        </label>
        <button class="btn small" type="button" :disabled="!groupId" data-action="move" @click="doMove">
          移动
        </button>
        <p class="hint">
          只能整块移动：若移动会拆散某个上级分组或跨度的格，操作会被拒绝并说明原因。
        </p>
      </div>

      <div class="struct-column">
        <h3>合并 / 拆回表头</h3>
        <label class="field">
          <span>方向</span>
          <select
            :value="mergeAxis"
            data-test="merge-axis"
            @change="switchMergeAxis(($event.target as HTMLSelectElement).value as 'col' | 'row')"
          >
            <option value="col">列表头</option>
            <option value="row">行表头</option>
          </select>
        </label>
        <div class="merge-list">
          <div v-for="h in mergeHeadersList" :key="`mc-${h.id}`" class="merge-row">
            <label class="merge-check">
              <input
                type="checkbox"
                :value="h.id"
                :checked="mergeIds.includes(h.id)"
                @change="toggleMerge(h.id)"
              />
              <span class="merge-text">{{ levelBadge(h.level) }} {{ h.text }}</span>
              <span class="merge-loc">
                第 {{ h.start + 1 }}–{{ h.start + h.span }} {{ mergeAxis === 'col' ? '列' : '行' }}
              </span>
            </label>
            <button
              v-if="h.mergedFrom?.length"
              class="btn tiny"
              type="button"
              :data-split="h.id"
              @click="doSplit(h.id)"
            >
              拆回
            </button>
          </div>
        </div>
        <div class="merge-editor">
          <label class="field">
            <span>合并后的标题</span>
            <input v-model="mergeText" type="text" placeholder="例如：上半年" data-test="merge-text" />
          </label>
          <div class="merge-actions">
            <button
              class="btn small"
              type="button"
              :disabled="mergeIds.length < 2"
              data-action="merge"
              @click="doMerge"
            >
              合并选中{{ mergeAxis === 'col' ? '列' : '行' }}标题（{{ mergeIds.length }}）
            </button>
            <button class="btn small" type="button" @click="resetSelection">清空选择</button>
          </div>
          <p v-if="mergeError" class="alert warn" data-test="merge-error">{{ mergeError }}</p>
        </div>
      </div>
    </div>

    <div v-if="lastChange" class="last-change" data-test-last-change>
      <strong>{{ lastChange.summary }}</strong>
      <p v-if="lastChange.detail" class="muted">{{ lastChange.detail }}</p>
      <ul v-if="lastChange.invalidated.length" class="invalidated-list">
        <li v-for="(x, i) in lastChange.invalidated" :key="`inv-${i}`">
          显式引用失效：{{ x.cellReading }} —— 原引用的标题「{{ x.headerText }}」
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.struct-panel {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
  padding: 14px 16px;
  font-size: 13px;
  line-height: 1.55;
}
.panel-head {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
}
h2 {
  font-size: 15px;
  margin: 0;
}
.panel-head p {
  margin: 2px 0 0;
  font-size: 12px;
  max-width: 60ch;
}
h3 {
  font-size: 12px;
  letter-spacing: 0.04em;
  color: var(--muted);
  margin: 0 0 8px;
}
.head-actions {
  display: flex;
  gap: 6px;
  flex: none;
}
.struct-body {
  margin-top: 14px;
  display: grid;
  grid-template-columns: minmax(240px, 1fr) minmax(280px, 1.3fr);
  gap: 18px;
}
.struct-column {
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
select,
input[type='text'] {
  font: inherit;
  padding: 5px 6px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--surface);
  color: var(--ink);
  width: 100%;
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
  padding: 4px 10px;
  align-self: flex-start;
}
.btn.tiny {
  padding: 1px 7px;
  font-size: 11px;
}
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.merge-list {
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 6px 8px;
  max-height: 190px;
  overflow-y: auto;
  background: #fbfcfd;
}
.merge-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 2px 0;
  border-bottom: 1px dashed #eef2f7;
}
.merge-row:last-child {
  border-bottom: none;
}
.merge-check {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  font-size: 12px;
  flex: 1;
}
.merge-text {
  font-weight: 500;
}
.merge-loc {
  color: var(--muted);
  font-size: 11px;
}
.merge-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.merge-actions {
  display: flex;
  gap: 6px;
}
.last-change {
  margin-top: 14px;
  border: 1px solid #dbeafe;
  background: #eff6ff;
  border-radius: 6px;
  padding: 8px 10px;
  font-size: 12px;
}
.last-change p {
  margin: 3px 0 0;
}
.invalidated-list {
  list-style: none;
  padding: 0;
  margin: 6px 0 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.invalidated-list li {
  background: #fff7ed;
  border: 1px solid #fed7aa;
  color: #9a3412;
  border-radius: 4px;
  padding: 3px 7px;
  white-space: normal;
}
.hint {
  font-size: 11px;
  color: var(--muted);
  margin: 2px 0 0;
}
.muted {
  color: var(--muted);
}
.alert.warn {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
  border-radius: 5px;
  padding: 5px 8px;
}
</style>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Block, EditableField, EmailDoc } from '@/engine/types'
import type { SampleImageKey } from '@/data/images'
import { KIND_LABEL, blockLabel } from '@/engine/labels'
import { SAMPLE_IMAGE_ENTRIES } from '@/data/images'
import {
  canEditImage,
  editableFields,
  fieldValue,
  type BlockLocation,
} from '@/state/locate'

const props = defineProps<{
  doc: EmailDoc
  selectedBlockId: string | null
  location: BlockLocation | null
  hiddenBlockIds: readonly string[]
  canUndo: boolean
  undoLabel: string | null
  hasDraftChanges: boolean
}>()

const emit = defineEmits<{
  select: [blockId: string]
  'edit-field': [blockId: string, field: EditableField, value: string]
  'set-image': [blockId: string, imageKey: SampleImageKey | null]
  'toggle-hidden': [blockId: string]
  undo: []
  reset: []
}>()

const search = ref('')

interface IndexItem {
  block: Block
  ordinal: number
  title: string
  kindLabel: string
}

const indexItems = computed<IndexItem[]>(() =>
  props.doc.blocks.map((block, i) => ({
    block,
    ordinal: i + 1,
    title: blockLabel(block),
    kindLabel: KIND_LABEL[block.kind],
  })),
)

const visibleItems = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return indexItems.value
  return indexItems.value.filter(
    (item) =>
      item.block.id.toLowerCase().includes(q) ||
      item.title.toLowerCase().includes(q) ||
      item.kindLabel.includes(q),
  )
})

const fields = computed(() => (props.location ? editableFields(props.location.block) : []))
const currentImageKey = computed(() => {
  const block = props.location?.block
  if (!block) return ''
  if (block.kind === 'note' || block.kind === 'invite-card' || block.kind === 'hero') {
    return block.image?.key ?? ''
  }
  return ''
})

const imageOptions = computed(() =>
  SAMPLE_IMAGE_ENTRIES.filter(([key]) => key.endsWith('Alt') || !key.includes('-')),
)

// 输入即写回工作区 (工作区负责推进修订号与撤销点); 撤回/重置后
// 字段值会随文档对象一起替换, 不需要额外的本地缓冲。
function onInput(blockId: string, field: EditableField, event: Event) {
  const value = (event.target as HTMLInputElement | HTMLTextAreaElement).value
  emit('edit-field', blockId, field, value)
}

function displayValue(field: EditableField, block: Block): string {
  return fieldValue(block, field)
}

function onImageChange(blockId: string, event: Event) {
  const value = (event.target as HTMLSelectElement).value
  emit('set-image', blockId, value === '' ? null : (value as SampleImageKey))
}

function isHidden(blockId: string): boolean {
  return props.hiddenBlockIds.includes(blockId)
}
</script>

<template>
  <aside class="editor" aria-label="版块编辑与定位">
    <header class="editor-head">
      <h2>编辑与定位</h2>
      <div class="editor-actions">
        <button
          type="button"
          class="btn"
          :disabled="!canUndo"
          :title="undoLabel ? `撤回: ${undoLabel}` : '没有可撤回的修改'"
          data-action="undo"
          @click="emit('undo')"
        >撤回</button>
        <button
          type="button"
          class="btn"
          :disabled="!hasDraftChanges"
          data-action="reset-draft"
          @click="emit('reset')"
        >重置修改稿</button>
      </div>
    </header>

    <p class="editor-hint">
      修改稿的每一处编辑都会让两个窗口按各自条件重排; 选中版块后两窗会同时滚到对应位置。
    </p>

    <div class="editor-filter">
      <input
        v-model="search"
        type="search"
        class="search"
        placeholder="按 ID / 标题筛选版块"
        aria-label="筛选版块"
      />
    </div>

    <ol class="block-index" aria-label="版块索引">
      <li
        v-for="item in visibleItems"
        :key="item.block.id"
        :class="{ active: selectedBlockId === item.block.id }"
      >
        <button
          type="button"
          class="index-btn"
          :data-index-block="item.block.id"
          @click="emit('select', item.block.id)"
        >
          <span class="index-ordinal">#{{ item.ordinal }}</span>
          <span class="index-main">
            <span class="index-title">{{ item.title }}</span>
            <span class="index-kind">{{ item.kindLabel }} · <code>{{ item.block.id }}</code></span>
          </span>
          <span v-if="isHidden(item.block.id)" class="index-hidden">遮罩</span>
        </button>
      </li>
      <li v-if="visibleItems.length === 0" class="index-empty">没有匹配的版块</li>
    </ol>

    <div v-if="location" class="block-detail">
      <div class="detail-head">
        <div>
          <h3>#{{ location.ordinal }} {{ location.title }}</h3>
          <p class="detail-kind">{{ location.kindLabel }} · <code>{{ location.block.id }}</code></p>
        </div>
        <button
          type="button"
          class="btn btn-subtle"
          :data-action="`toggle-hidden-${location.block.id}`"
          @click="emit('toggle-hidden', location.block.id)"
        >{{ isHidden(location.block.id) ? '取消遮罩' : '临时遮罩' }}</button>
      </div>

      <div class="locator-grid" aria-label="两个窗口中的位置">
        <div
          v-for="side in [location.windowA, location.windowB]"
          :key="side.windowId"
          class="locator"
          :class="[`locator-${side.status}`]"
          :data-locator="side.windowId"
        >
          <div class="locator-head">
            <strong>{{ side.windowId }} 窗</strong>
            <span class="locator-source">{{ side.sourceLabel }}</span>
          </div>
          <div class="locator-env">{{ side.envLabel }} · {{ side.source === 'dom' ? '实测' : '估算' }}</div>
          <div class="locator-status">{{ side.placementText }}</div>
          <div class="locator-geom" v-if="side.yPx !== null">
            y={{ side.yPx }}px · 高 {{ side.heightPx }}px
          </div>
          <ul v-if="side.fallbacks.length > 0" class="locator-fallbacks">
            <li v-for="(text, i) in side.fallbacks" :key="i">{{ text }}</li>
          </ul>
          <p v-else class="locator-none">未用到后备内容</p>
        </div>
      </div>

      <p v-if="location.diverged" class="locator-diverge">
        两个窗口的落位不同: 规则或宽度已让这一块下移、未展示或改变高度。
      </p>

      <form class="field-form" @submit.prevent>
        <label v-for="spec in fields" :key="spec.key" class="field">
          <span class="field-label">{{ spec.label }}</span>
          <textarea
            v-if="spec.multiline"
            class="field-input"
            rows="2"
            :value="displayValue(spec.key, location.block)"
            :data-field="`${location.block.id}-${spec.key}`"
            @input="onInput(location.block.id, spec.key, $event)"
          ></textarea>
          <input
            v-else
            class="field-input"
            type="text"
            :value="displayValue(spec.key, location.block)"
            :data-field="`${location.block.id}-${spec.key}`"
            @input="onInput(location.block.id, spec.key, $event)"
          />
          <span class="field-hint">{{ spec.hint }}</span>
        </label>

        <label v-if="canEditImage(location.block)" class="field">
          <span class="field-label">样图</span>
          <select
            class="field-input"
            :value="currentImageKey"
            :data-field="`${location.block.id}-image`"
            @change="onImageChange(location.block.id, $event)"
          >
            <option value="">（无样图）</option>
            <option v-for="[key, image] in imageOptions" :key="key" :value="key">
              {{ image.label }} · {{ image.width }}×{{ image.height }}
            </option>
          </select>
          <span class="field-hint">样图决定块高; 换图后两窗会重新测量。</span>
        </label>
      </form>
    </div>

    <p v-else class="editor-empty">在左侧版块索引或任一窗口里选一个版块。</p>
  </aside>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  background: var(--proof-surface);
  border: 1px solid var(--proof-border);
  border-radius: var(--proof-radius);
  box-shadow: var(--proof-shadow);
  min-width: 0;
}

.editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.editor-head h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
}

.editor-actions {
  display: flex;
  gap: 6px;
}

.btn {
  border: 1px solid var(--proof-border-strong);
  background: var(--proof-surface);
  border-radius: 8px;
  padding: 4px 10px;
  font-size: 11.5px;
  color: var(--proof-text);
}

.btn:hover:not(:disabled) {
  border-color: var(--proof-accent);
  color: var(--proof-accent);
}

.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.btn-subtle {
  border-color: var(--proof-border);
  color: var(--proof-text-muted);
}

.editor-hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--proof-text-muted);
}

.editor-filter .search {
  width: 100%;
  padding: 6px 10px;
  border: 1px solid var(--proof-border);
  border-radius: 8px;
  font-size: 12px;
  background: var(--proof-surface-2);
}

.block-index {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 208px;
  overflow: auto;
  border: 1px solid var(--proof-border);
  border-radius: 8px;
  background: var(--proof-surface-2);
}

.block-index li {
  margin: 0;
}

.block-index li.active {
  background: var(--proof-accent-soft);
}

.index-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 0;
  background: transparent;
  text-align: left;
  font-size: 12px;
}

.index-btn:hover {
  background: rgba(47, 111, 237, 0.06);
}

.index-ordinal {
  flex: none;
  width: 22px;
  font-size: 10.5px;
  color: var(--proof-text-muted);
  font-variant-numeric: tabular-nums;
}

.index-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.index-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}

.index-kind {
  font-size: 10px;
  color: var(--proof-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.index-hidden {
  margin-left: auto;
  flex: none;
  font-size: 10px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--proof-issue-soft);
  color: var(--proof-issue);
}

.index-empty {
  padding: 10px;
  font-size: 12px;
  color: var(--proof-text-muted);
  text-align: center;
}

.block-detail {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-top: 1px solid var(--proof-border);
  padding-top: 10px;
}

.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.detail-head h3 {
  margin: 0;
  font-size: 13.5px;
}

.detail-kind {
  margin: 2px 0 0;
  font-size: 11px;
  color: var(--proof-text-muted);
}

.locator-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.locator {
  border: 1px solid var(--proof-border);
  border-radius: 9px;
  padding: 8px 9px;
  font-size: 11px;
  background: var(--proof-surface-2);
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.locator-rendered {
  border-color: #bcd8c9;
}

.locator-pushed {
  border-color: #ecd6a8;
  background: #fffaf0;
}

.locator-hidden {
  border-color: #f0cdbf;
  background: var(--proof-issue-soft);
}

.locator-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.locator-source {
  font-size: 10px;
  color: var(--proof-text-muted);
}

.locator-env {
  color: var(--proof-text-muted);
  font-variant-numeric: tabular-nums;
}

.locator-status {
  font-weight: 600;
}

.locator-geom {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10.5px;
  color: var(--proof-text-muted);
}

.locator-fallbacks {
  margin: 2px 0 0;
  padding-left: 14px;
  color: var(--proof-note);
}

.locator-none {
  margin: 2px 0 0;
  color: var(--proof-text-muted);
}

.locator-diverge {
  margin: 0;
  font-size: 11px;
  color: var(--proof-issue);
}

.field-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.field-label {
  font-size: 11px;
  font-weight: 600;
}

.field-input {
  width: 100%;
  padding: 5px 8px;
  border: 1px solid var(--proof-border);
  border-radius: 7px;
  font-size: 12px;
  background: var(--proof-surface);
  resize: vertical;
}

.field-hint {
  font-size: 10.5px;
  color: var(--proof-text-muted);
}

.editor-empty {
  margin: 0;
  padding: 12px;
  font-size: 12px;
  color: var(--proof-text-muted);
  text-align: center;
}
</style>

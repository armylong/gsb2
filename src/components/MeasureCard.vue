<script setup lang="ts">
import { ref } from 'vue'
import type { Measure } from '../core/types'
import { CARD_W, CARD_H } from '../core/layout'

export interface CardMembership {
  markId: string
  color: string
  title: string
}

const props = defineProps<{
  measure: Measure
  selected: boolean
  flash: boolean
  picking: boolean
  memberships: CardMembership[]
}>()

const emit = defineEmits<{
  (e: 'click', id: string): void
  (e: 'move', id: string, dir: -1 | 1): void
  (e: 'remove', id: string): void
  (e: 'rename', id: string, label: string): void
  (e: 'reorder', dragId: string, targetId: string, where: 'before' | 'after'): void
}>()

const editing = ref(false)
const draft = ref('')
const dragId = ref<string | null>(null)
const dropWhere = ref<'before' | 'after' | null>(null)
const rootEl = ref<HTMLElement | null>(null)

function startEdit(): void {
  draft.value = props.measure.label
  editing.value = true
}

function commitEdit(): void {
  if (editing.value) emit('rename', props.measure.id, draft.value)
  editing.value = false
}

function cancelEdit(): void {
  editing.value = false
}

function onDragStart(e: DragEvent): void {
  dragId.value = props.measure.id
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', props.measure.id)
  }
}

function onDragOver(e: DragEvent): void {
  if (!dragId.value || dragId.value === props.measure.id) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  const el = rootEl.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  dropWhere.value = e.clientX - rect.left < rect.width / 2 ? 'before' : 'after'
}

function onDrop(e: DragEvent): void {
  e.preventDefault()
  const id = dragId.value ?? e.dataTransfer?.getData('text/plain') ?? null
  const where = dropWhere.value ?? 'before'
  if (id && id !== props.measure.id) {
    emit('reorder', id, props.measure.id, where)
  }
  dropWhere.value = null
  dragId.value = null
}

function onDragEnd(): void {
  dropWhere.value = null
  dragId.value = null
}
</script>

<template>
  <div
    ref="rootEl"
    class="measure-card"
    :class="{
      'is-selected': selected,
      'is-flash': flash,
      'is-picking': picking,
      'drop-before': dropWhere === 'before',
      'drop-after': dropWhere === 'after',
      'dragging': dragId === measure.id,
    }"
    :style="{ width: `${CARD_W}px`, minHeight: `${CARD_H}px` }"
    draggable="true"
    :data-measure-id="measure.id"
    :title="`原谱第 ${measure.label} 小节（可拖动换位，编号跟随本小节）`"
    @click="emit('click', measure.id)"
    @dblclick="startEdit"
    @dragstart="onDragStart"
    @dragover="onDragOver"
    @dragleave="dropWhere = null"
    @drop="onDrop"
    @dragend="onDragEnd"
  >
    <div class="card-toolbar" @click.stop>
      <span class="grip" aria-hidden="true" title="拖动换位">⠿</span>
      <span class="card-ops">
        <button
          type="button"
          class="op-btn"
          title="向左移动一位"
          aria-label="前移小节"
          @click="emit('move', measure.id, -1)"
        >‹</button>
        <button
          type="button"
          class="op-btn"
          title="向右移动一位"
          aria-label="后移小节"
          @click="emit('move', measure.id, 1)"
        >›</button>
        <button
          type="button"
          class="op-btn op-danger"
          title="删除这个小节（引用它的记号会报错）"
          aria-label="删除小节"
          @click="emit('remove', measure.id)"
        >✕</button>
      </span>
    </div>

    <div class="card-number" :title="`双击修改编号`">
      <input
        v-if="editing"
        v-model="draft"
        class="label-input"
        maxlength="6"
        autofocus
        @click.stop
        @blur="commitEdit"
        @keydown.enter="commitEdit"
        @keydown.esc="cancelEdit"
      />
      <template v-else>{{ measure.label }}</template>
    </div>

    <div class="card-dots">
      <span
        v-for="mem in memberships"
        :key="`${mem.markId}-${mem.title}`"
        class="member-dot"
        :style="{ backgroundColor: mem.color }"
        :title="mem.title"
      ></span>
      <span v-if="memberships.length === 0" class="no-mark">无记号</span>
    </div>

    <span v-if="dropWhere === 'before'" class="drop-line line-before"></span>
    <span v-if="dropWhere === 'after'" class="drop-line line-after"></span>
  </div>
</template>

<style scoped>
.measure-card {
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 6px 8px;
  background: linear-gradient(180deg, #fffdf8 0%, #fbf6ea 100%);
  border: 1.5px solid #ddd2bd;
  border-radius: 12px;
  box-shadow: 0 1px 2px rgba(74, 58, 32, 0.08), 0 3px 10px rgba(74, 58, 32, 0.06);
  cursor: pointer;
  transition: transform 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
  user-select: none;
}
.measure-card:hover {
  border-color: #c9b48f;
  transform: translateY(-2px);
  box-shadow: 0 4px 14px rgba(74, 58, 32, 0.14);
}
.measure-card.is-selected {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(180, 69, 47, 0.18), 0 6px 18px rgba(180, 69, 47, 0.16);
  transform: translateY(-2px);
}
.measure-card.is-picking {
  border-style: dashed;
  border-color: var(--accent);
  animation: pick-pulse 1.4s ease-in-out infinite;
}
.measure-card.is-flash {
  animation: flash-card 0.5s ease-in-out 3;
}
.measure-card.dragging {
  opacity: 0.45;
}
@keyframes pick-pulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(180, 69, 47, 0.25); }
  50% { box-shadow: 0 0 0 5px rgba(180, 69, 47, 0.08); }
}
@keyframes flash-card {
  0%, 100% { box-shadow: 0 0 0 0 rgba(29, 78, 216, 0); }
  50% { box-shadow: 0 0 0 4px rgba(29, 78, 216, 0.35); border-color: #1d4ed8; }
}

.card-toolbar {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  opacity: 0;
  transition: opacity 0.12s ease;
}
.measure-card:hover .card-toolbar,
.measure-card.is-selected .card-toolbar,
.measure-card:focus-within .card-toolbar {
  opacity: 1;
}
.grip {
  font-size: 13px;
  color: #b3a588;
  cursor: grab;
  line-height: 1;
  padding: 0 2px;
}
.card-ops {
  display: flex;
  gap: 2px;
}
.op-btn {
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: #efe7d6;
  color: #6f6249;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.op-btn:hover {
  background: #e2d5b8;
  color: #3a3122;
}
.op-danger:hover {
  background: #f3d9d4;
  color: #b4452f;
}

.card-number {
  font-family: var(--font-serif);
  font-size: 30px;
  font-weight: 700;
  line-height: 1.1;
  color: #2f281c;
  min-height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  text-align: center;
}
.label-input {
  width: 100%;
  font-family: var(--font-serif);
  font-size: 24px;
  font-weight: 700;
  text-align: center;
  border: 1.5px solid var(--accent);
  border-radius: 6px;
  padding: 0 2px;
  color: #2f281c;
  background: #fff;
  outline: none;
}

.card-dots {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 14px;
  flex-wrap: wrap;
}
.member-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1.5px solid rgba(255, 255, 255, 0.9);
  box-shadow: 0 0 0 1px rgba(60, 45, 20, 0.18);
}
.no-mark {
  font-size: 10px;
  color: #b3a588;
  letter-spacing: 0.05em;
}

.drop-line {
  position: absolute;
  top: 4px;
  bottom: 4px;
  width: 4px;
  border-radius: 4px;
  background: var(--accent);
  z-index: 5;
  pointer-events: none;
}
.line-before { left: -8px; }
.line-after { right: -8px; }
</style>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import {
  state,
  addPlacement,
  remainingCount,
  placedCountByType,
  grainBadge,
  setTypeCount,
  setTypeSize,
  setTypeName,
  setTypeGrain,
  addType,
  removeType,
} from '../store'
import type { Grain } from '../types'

const rows = computed(() =>
  state.types.map((t) => ({
    type: t,
    placed: placedCountByType.value.get(t.id) ?? 0,
    left: remainingCount(t),
  })),
)

const editingId = ref<string | null>(null)
const draft = reactive<{ name: string; w: number; h: number; grain: Grain }>({
  name: '',
  w: 60,
  h: 60,
  grain: 'none',
})

function onCount(e: Event, id: string) {
  const v = Number((e.target as HTMLInputElement).value)
  if (Number.isFinite(v)) setTypeCount(id, v)
}

function startEdit(id: string) {
  const t = state.types.find((x) => x.id === id)
  if (!t) return
  editingId.value = id
  draft.name = t.name
  draft.w = t.w
  draft.h = t.h
  draft.grain = t.grain
}

function applyEdit(id: string) {
  setTypeName(id, draft.name)
  setTypeGrain(id, draft.grain)
  setTypeSize(id, draft.w, draft.h)
  editingId.value = null
}

function cancelEdit() {
  editingId.value = null
}

function onAdd() {
  const id = addType()
  startEdit(id)
}

const grainOptions: { key: Grain; label: string; hint: string }[] = [
  { key: 'none', label: '无纹向', hint: '四个方向都能放' },
  { key: 'horizontal', label: '横纹', hint: '只能 0° / 180°' },
  { key: 'vertical', label: '竖纹', hint: '只能 90° / 270°' },
]

function grainHintText(g: Grain) {
  return grainOptions.find((o) => o.key === g)?.hint ?? ''
}
</script>

<template>
  <section class="panel">
    <h2>
      牌子
      <button class="btn ghost small add-type" data-testid="add-type" @click="onAdd">+ 自定义牌型</button>
    </h2>
    <div class="type-list">
      <div v-for="row in rows" :key="row.type.id" class="type-row" :data-type-id="row.type.id">
        <span class="swatch" :style="{ background: row.type.color }" />
        <div class="type-main">
          <div class="type-name">{{ row.type.name }}</div>
          <div class="type-meta">
            {{ row.type.w }} × {{ row.type.h }} mm · {{ grainBadge(row.type) }}
          </div>
          <div class="type-progress">
            <span class="done" :class="{ full: row.left === 0 }">已排 {{ row.placed }}</span>
            <span>/</span>
            <input
              class="count-input"
              type="number"
              min="0"
              step="1"
              :value="row.type.count"
              :aria-label="`${row.type.name} 数量`"
              @change="onCount($event, row.type.id)"
            />
            块
            <span v-if="row.left > 0" class="left-tag">还差 {{ row.left }}</span>
          </div>
        </div>
        <div class="type-btns">
          <button
            class="btn icon"
            :disabled="row.left === 0"
            :title="row.left === 0 ? '数量已排满' : `摆放一块 ${row.type.name}`"
            :data-testid="`add-${row.type.id}`"
            @click="addPlacement(row.type.id)"
          >
            +
          </button>
          <button class="btn ghost icon" title="改宽高 / 纹向" @click="startEdit(row.type.id)">✎</button>
        </div>
      </div>
    </div>

    <div v-if="editingId" class="type-editor" data-testid="type-editor">
      <template v-for="row in rows.filter((r) => r.type.id === editingId)" :key="row.type.id">
        <div class="editor-title">改「{{ row.type.name }}」</div>
        <label class="field">
          <span>名称</span>
          <input v-model="draft.name" type="text" maxlength="16" />
        </label>
        <div class="editor-row">
          <label class="field">
            <span>宽</span>
            <div class="input-unit">
              <input v-model.number="draft.w" type="number" min="5" step="1" />
              <em>mm</em>
            </div>
          </label>
          <label class="field">
            <span>高</span>
            <div class="input-unit">
              <input v-model.number="draft.h" type="number" min="5" step="1" />
              <em>mm</em>
            </div>
          </label>
        </div>
        <div class="field">
          <span>纹向</span>
          <div class="seg">
            <button
              v-for="g in grainOptions"
              :key="g.key"
              class="seg-btn"
              :class="{ active: draft.grain === g.key }"
              @click="draft.grain = g.key"
            >
              {{ g.label }}
            </button>
          </div>
          <em class="hint">{{ grainHintText(draft.grain) }}</em>
        </div>
        <div class="btn-grid">
          <button class="btn small" data-testid="apply-type-edit" @click="applyEdit(row.type.id)">应用</button>
          <button class="btn ghost small" @click="cancelEdit">取消</button>
          <button
            v-if="!row.type.key"
            class="btn ghost small danger-text"
            title="删除这个自定义牌型"
            @click="removeType(row.type.id); cancelEdit()"
          >
            删除
          </button>
        </div>
      </template>
    </div>

    <p class="panel-hint">点「+」自动找空位；拖到板上更灵活。✎ 可改宽高与纹向，已排的牌会保留并标出受影响的部分。</p>
  </section>
</template>

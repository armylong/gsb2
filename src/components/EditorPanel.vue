<script setup lang="ts">
import { computed } from 'vue'
import { state, act } from '../store'
import { getSample, emojiFor } from '../samples'
import type { FlowerGroup } from '../types'

const sample = computed(() => getSample(state.sampleId))
const selected = computed<FlowerGroup | undefined>(() =>
  state.draft.groups.find((g) => g.id === state.selectedGroupId),
)
const varieties = computed(() => Array.from(new Set(state.draft.groups.map((g) => g.variety))))
const fixedGroups = computed(() => state.draft.groups.filter((g) => g.fixed))

function setNumber(field: 'duration' | 'cover' | 'cellStart', e: Event): void {
  if (!selected.value) return
  const v = Number((e.target as HTMLInputElement).value)
  if (Number.isFinite(v)) act.updateGroup(selected.value.id, { [field]: v } as Partial<FlowerGroup>)
}

function setStart(e: Event): void {
  if (!selected.value) return
  const v = (e.target as HTMLInputElement).value
  if (v) act.updateGroup(selected.value.id, { start: v })
}

function setFixed(e: Event): void {
  if (!selected.value) return
  act.updateGroup(selected.value.id, { fixed: (e.target as HTMLInputElement).checked })
}

function onOffset(variety: string, e: Event): void {
  act.setOffset(variety, Number((e.target as HTMLInputElement).value))
}

function offsetOf(variety: string): number {
  return state.draft.offsets[variety] ?? 0
}
</script>

<template>
  <section id="editor-panel" class="card">
    <div class="card-head" style="margin-bottom: 6px">
      <h2 class="card-title">⑤ 花组编辑</h2>
      <span class="badge badge-neutral">{{ state.draft.groups.length }} 组</span>
      <span style="flex: 1"></span>
      <button type="button" class="btn btn-sm btn-primary" @click="act.addGroup()">＋ 添加花组</button>
    </div>

    <div class="group-list" role="listbox" aria-label="花组列表">
      <button
        v-for="g in state.draft.groups"
        :key="g.id"
        type="button"
        class="group-item"
        :class="{ active: state.selectedGroupId === g.id }"
        @click="act.selectGroup(g.id)"
      >
        <span class="dot" :style="{ background: g.color }"></span>
        <span class="gtext">
          <span class="gname">
            {{ emojiFor(g.variety) }} {{ g.name }}
            <span v-if="g.fixed" class="lock-tag">🔒固定</span>
          </span>
          <span class="gmeta">
            {{ g.variety }} · 第{{ g.cellStart + 1 }}–{{ g.cellStart + g.cover }}格 · {{ g.duration }}天
          </span>
        </span>
      </button>
    </div>

    <div v-if="selected" class="editor-form">
      <div class="section-title">编辑「{{ selected.name }}」</div>

      <div class="field">
        <label for="g-name">花组名称</label>
        <input id="g-name" class="input" v-model="selected.name" />
      </div>

      <div class="row2">
        <div class="field">
          <label for="g-variety">品种（决定迟开偏移）</label>
          <input id="g-variety" class="input" list="variety-options" v-model="selected.variety" />
          <datalist id="variety-options">
            <option v-for="v in varieties" :key="v" :value="v"></option>
          </datalist>
        </div>
        <div class="field">
          <label for="g-color">身份色</label>
          <input
            id="g-color"
            type="color"
            v-model="selected.color"
            style="width: 100%; height: 34px; padding: 2px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--surface)"
          />
        </div>
      </div>

      <div class="field">
        <label for="g-start">预计开始日（当天算第 1 天）</label>
        <input
          id="g-start"
          type="date"
          class="input"
          :value="selected.start"
          @change="setStart"
        />
      </div>

      <div class="row2">
        <div class="field">
          <label for="g-duration">持续时间（天）</label>
          <input
            id="g-duration"
            type="number"
            class="input"
            min="1"
            max="200"
            :value="selected.duration"
            @input="setNumber('duration', $event)"
          />
        </div>
        <div class="field">
          <label for="g-cover">覆盖相邻格数</label>
          <input
            id="g-cover"
            type="number"
            class="input"
            min="1"
            :max="sample.cellCount - selected.cellStart"
            :value="selected.cover"
            @input="setNumber('cover', $event)"
          />
        </div>
      </div>

      <div class="field">
        <label for="g-cellstart">起始格（覆盖第 {{ selected.cellStart + 1 }} –
          {{ Math.min(sample.cellCount, selected.cellStart + selected.cover) }} 格）</label>
        <select
          id="g-cellstart"
          class="input"
          :value="selected.cellStart"
          @change="setNumber('cellStart', $event)"
        >
          <option v-for="i in sample.cellCount" :key="i" :value="i - 1">第 {{ i }} 格开始</option>
        </select>
      </div>

      <label class="check-row" style="margin: 4px 0 10px; display: flex">
        <input type="checkbox" :checked="selected.fixed" @change="setFixed" />
        固定不变的花组：整体迟开模拟时不跟着偏移
      </label>

      <div class="inline-actions">
        <button type="button" class="btn btn-sm btn-danger" @click="act.removeGroup(selected.id)">
          删除该花组
        </button>
      </div>
    </div>
    <div v-else class="editor-empty">
      在上方列表或时间条里点选一个花组，即可修改它的开始日、持续天数和覆盖格数。
    </div>
  </section>

  <section class="card">
    <div class="card-head" style="margin-bottom: 6px">
      <h2 class="card-title">⑥ 整体迟开模拟</h2>
    </div>
    <p class="help-text" style="margin: 0 0 10px">
      给每个品种设一个「整体晚开天数」，在「迟开模拟 / 并排对比」视图里统一后移；带 🔒
      的固定花组（{{ fixedGroups.map((g) => g.name).join('、') || '无' }}）始终保持原日期。
    </p>

    <div v-for="v in varieties" :key="v" class="offset-row">
      <label :for="`off-${v}`">
        <span>{{ emojiFor(v) }}</span>
        <span class="off-name">{{ v }}</span>
      </label>
      <input
        :id="`off-${v}`"
        type="range"
        min="0"
        max="30"
        step="1"
        :value="offsetOf(v)"
        @input="onOffset(v, $event)"
      />
      <span class="offset-val">{{ offsetOf(v) > 0 ? `+${offsetOf(v)}` : '0' }} 天</span>
    </div>

    <button type="button" class="btn btn-primary btn-sm" style="margin-top: 6px" @click="act.setMode('compare')">
      打开与原计划并排对比 →
    </button>
  </section>

  <section class="card">
    <div class="card-head" style="margin-bottom: 6px">
      <h2 class="card-title">⑦ 固定留白格</h2>
      <span class="badge badge-reserved">{{ state.draft.reserved.length }} / 2 格</span>
    </div>
    <p class="help-text" style="margin: 0 0 10px">
      保留一两格不放花（校牌、井盖、古树池等），这些格子的空档会归类为「计划留白」，不会被当成断档。
    </p>
    <div class="reserved-grid">
      <button
        v-for="i in sample.cellCount"
        :key="i"
        type="button"
        class="res-cell"
        :class="{ on: state.draft.reserved.includes(i - 1) }"
        :title="`第 ${i} 格：${state.draft.reserved.includes(i - 1) ? '已设为固定留白，点击取消' : '点击设为固定留白'}`"
        @click="act.toggleReserved(i - 1)"
      >
        {{ i }}
      </button>
    </div>
    <p class="help-text" style="margin: 10px 0 0">
      当前留白：
      <b style="color: var(--res-ink)">
        {{ state.draft.reserved.length ? state.draft.reserved.map((c) => `第 ${c + 1} 格`).join('、') : '未设置' }}
      </b>
    </p>
  </section>
</template>

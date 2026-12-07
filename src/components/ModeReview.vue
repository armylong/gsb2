<script setup lang="ts">
import { computed } from 'vue'
import { addrName } from '../engine/address'
import { ANCHOR_MODES } from '../engine/modes'
import { refOccurrences } from '../engine/formula'
import { rectName } from '../engine/fill'
import type { useWorkbook } from '../state/workbook'

const props = defineProps<{ wb: ReturnType<typeof useWorkbook> }>()
const wb = props.wb

const rows = computed(() => wb.modeTableForSelected())
const cell = computed(() => wb.reviewCell.value)
const formulaCells = computed(() => wb.selectionFormulaCells.value)
const occurrences = computed(() => {
  const ast = cell.value.ast
  if (!ast) return []
  return refOccurrences(ast).map((o) => ({
    ...o,
    absRow: o.ref.kind === 'cell' ? o.ref.absRow : o.ref.absStartRow,
    absCol: o.ref.kind === 'cell' ? o.ref.absCol : o.ref.absStartCol,
  }))
})

function toggle(index: number, which: 'row' | 'col'): void {
  wb.toggleAnchor(index, which)
}

function applyMode(mode: 'relative' | 'row' | 'col' | 'both'): void {
  wb.applyModeToSelection(mode)
}

function chooseReview(k: string): void {
  wb.chooseReview(k)
}

const hasLastFill = computed(() => !!wb.lastFill.value)
const lastFillSourceName = computed(() => {
  const r = wb.lastFill.value?.sourceRect
  if (!r) return ''
  return rectName(r)
})
</script>

<template>
  <section class="panel mode-panel">
    <header class="panel-head">
      <div>
        <h2>固定方式复核</h2>
        <p class="sub">
          当前 <code>{{ wb.reviewKeyResolved.value }}</code>
          <template v-if="hasLastFill">
            · 上次填充源区
            <code>{{ lastFillSourceName }}</code>
            <button class="link" @click="wb.selectLastFillSource()">折回源区</button>
          </template>
        </p>
      </div>
    </header>

    <div v-if="formulaCells.length > 1" class="review-switch">
      <span class="chips-label">选区里的公式格：</span>
      <button
        v-for="k in formulaCells"
        :key="k"
        class="chip mono"
        :class="{ chosen: k === wb.reviewKeyResolved.value }"
        @click="chooseReview(k)"
      >
        {{ k }}
      </button>
    </div>
    <p v-if="wb.singleCell.value === false" class="sub">
      上方是选区里每个公式格，点一个就按它的公式列出四种固定方式；
      「把整个选区统一改成」会改写选区里所有公式格。
    </p>

    <div v-if="occurrences.length" class="locker-list">
      <div class="locker" v-for="o in occurrences" :key="o.index">
        <span class="locker-name">
          <code>{{ o.text }}</code>
          <span v-if="o.ref.kind === 'range'" class="tag">范围</span>
        </span>
        <div class="locker-btns">
          <button
            :class="{ on: o.absRow }"
            class="lock-btn"
            @click="toggle(o.index, 'row')"
          >
            {{ o.absRow ? '行已锁 $' : '锁行' }}
          </button>
          <button
            :class="{ on: o.absCol }"
            class="lock-btn"
            @click="toggle(o.index, 'col')"
          >
            {{ o.absCol ? '列已锁 $' : '锁列' }}
          </button>
        </div>
      </div>
    </div>
    <p v-else class="empty-tip">
      这个格子没有公式。选中一个公式格（例如样例里的 D2），就能看到它每个引用的固定方式。
    </p>

    <div v-if="rows.length" class="mode-table-wrap">
      <table class="mode-table">
        <thead>
          <tr>
            <th>固定方式</th>
            <th>形式</th>
            <th>向右拖一格</th>
            <th>向下拖一格</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.mode">
            <td>
              <strong>{{ r.mode }}</strong>
              <div class="hint">{{ r.hint }}</div>
            </td>
            <td class="mono">{{ r.sample }}</td>
            <td class="mono">{{ r.right }}</td>
            <td class="mono">{{ r.down }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="rows.length" class="batch-row">
      <span>把整个选区统一改成：</span>
      <button
        v-for="m in ANCHOR_MODES"
        :key="m.mode"
        class="ghost small"
        :title="m.hint"
        @click="applyMode(m.mode)"
      >
        {{ m.label }}
      </button>
    </div>

    <div v-if="wb.lastFill.value" class="last-fill-box">
      <h3>上次填充记录</h3>
      <p class="sub">
        <code>{{ rectName(wb.lastFill.value.sourceRect) }}</code>
        <span class="arrow2">→</span>
        <code>{{ rectName(wb.lastFill.value.targetRect) }}</code> ·
        {{ wb.lastFill.value.rows.length }} 格 · 可整次撤销
      </p>
      <div class="last-fill-actions">
        <button class="ghost small" @click="wb.undo()">撤销这次填充</button>
        <button class="ghost small" @click="wb.selectLastFillSource()">折回源区复核</button>
      </div>
      <ol class="last-fill-list">
        <li v-for="r in wb.lastFill.value.rows" :key="r.key">
          <code>{{ r.key }}</code>
          <span class="mono">{{ r.formula }}</span>
          <span class="arrow2">⇒</span>
          <span class="mono result">{{ r.result || '—' }}</span>
        </li>
      </ol>
    </div>

    <p class="sr-hint">
      提示：方向键选格，Shift+方向键扩选；回车进入试填，方向键调目标，再按回车应用。
      单个格子还有右下角的小方块可拖动填充。
      <span v-if="wb.cursor.value">{{ addrName(wb.cursor.value) }}</span>
    </p>
  </section>
</template>

<script setup lang="ts">
/**
 * 原稿拖选后的反查读数：
 * 显示所选文字跨了哪几帖 / 哪几列 / 哪些行；
 * 点列芯片或合占数字标签 -> 舞台切帖并把对应字滚到视野中央。
 */
import { computed } from 'vue'
import { selectionTrace, setFocusOffset } from '../store'

const trace = computed(() => selectionTrace.value)
const snippet = computed(() => {
  const t = trace.value?.text ?? ''
  return t.replace(/\r?\n/g, ' ⏎ ')
})

function locateColumn(colIndex: number) {
  const tr = trace.value
  if (!tr) return
  const hit = tr.cells.find((c) => c.location.colIndex === colIndex)
  if (hit) setFocusOffset(hit.cell.chars[0].offset)
}

function locateCell(cellId: string, offset: number) {
  void cellId
  setFocusOffset(offset)
}
</script>

<template>
  <div v-if="trace && trace.chars.length > 0" class="trace-box">
    <div>
      所选 <b>{{ trace.chars.length }}</b> 字，跨
      <b>{{ trace.columns.length }}</b> 列、<b>{{ trace.pages.length }}</b> 帖
      <span v-if="trace.mergedDigits.length">；其中 {{ trace.mergedDigits.length }} 组数字合占一格</span>
    </div>
    <div class="trace-box__text" :title="snippet">{{ snippet }}</div>

    <div class="trace-col-chips">
      <button
        v-for="col in trace.columns"
        :key="col.colIndex"
        type="button"
        class="trace-col-chip"
        @click="locateColumn(col.colIndex)"
      >
        第{{ col.pageIndex + 1 }}帖 · 右起第{{ col.colInPage + 1 }}列
        （第{{ col.rows.map((r) => r + 1).join('、') }}格）
      </button>
    </div>

    <div v-for="g in trace.mergedDigits" :key="g.cell.id" class="trace-digit-note">
      <span>挤在一格的两个数字：</span>
      <button
        v-for="d in g.digits"
        :key="d.offset"
        type="button"
        class="trace-digit-tag"
        :title="`原稿第 ${d.seq + 1} 字，点击定位`"
        @click="locateCell(g.cell.id, d.offset)"
      >
        {{ d.ch }} <small style="font-family:var(--font-ui);font-size:10px">第{{ d.seq + 1 }}字</small>
      </button>
      <span style="color:var(--ink-soft)">同一格内左右两个位置，点数字可分别找回</span>
    </div>
  </div>
</template>

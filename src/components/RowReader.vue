<script setup lang="ts">
import { inject, computed } from 'vue'
import { readingOrder, rowNarration } from '../engine/engine'
import { STITCH_META } from '../engine/stitch'
import type { Cell } from '../engine/types'
import { STORE_KEY } from '../injection'

const store = inject(STORE_KEY)!

const order = computed(() =>
  store.currentRow.value ? readingOrder(store.currentRow.value) : [],
)
const narration = computed(() =>
  store.currentRow.value ? rowNarration(store.currentRow.value) : [],
)

const currentOrdinal = computed(() => {
  if (!store.currentCell.value) return null
  const idx = order.value.findIndex((c) => c.key === store.currentCell.value!.key)
  return idx >= 0 ? idx + 1 : null
})

const remaining = computed(() => {
  const row = store.currentRow.value
  if (!row) return 0
  return Math.max(row.needed - store.walker.consumed, 0)
})

function jumpTo(cell: Cell): void {
  store.gotoCell(cell)
}
</script>

<template>
  <div class="card">
    <div class="card-title">
      逐行走读
      <span class="tag">
        第 {{ store.walker.rowIndex + 1 }} / {{ store.rows.value.length }} 行
        {{ store.currentRow.value?.dir === 'ltr' ? '→ 从左向右' : '← 从右向左' }}
      </span>
    </div>

    <div class="stat-grid">
      <div class="stat">
        <span class="k">行前针数</span>
        <span class="v">{{ store.currentRow.value?.before ?? '–' }}</span>
      </div>
      <div class="stat">
        <span class="k">已吃针数</span>
        <span class="v delta-up">{{ store.walker.consumed }}</span>
      </div>
      <div class="stat">
        <span class="k">本行还要</span>
        <span class="v">{{ remaining }}</span>
      </div>
      <div class="stat">
        <span class="k">行后针数</span>
        <span :class="['v',
          (store.currentRow.value?.after ?? 0) > (store.currentRow.value?.before ?? 0)
            ? 'delta-up'
            : (store.currentRow.value?.after ?? 0) < (store.currentRow.value?.before ?? 0)
              ? 'delta-down'
              : '',
        ]">{{ store.currentRow.value?.after ?? '–' }}</span>
      </div>
    </div>

    <div class="toolbar" style="margin-bottom: 10px">
      <button :disabled="store.walker.rowIndex === 0" @click="store.stepRow(-1)">← 上一行</button>
      <button
        :disabled="store.walker.rowIndex >= store.rows.value.length - 1"
        @click="store.stepRow(1)"
      >下一行 →</button>
      <span style="width: 1px; height: 22px; background: var(--line)" />
      <button @click="store.stepCell(-1)">退一格</button>
      <button class="primary" @click="store.stepCell(1)">
        {{ remaining === 0 ? '进入下一行' : '走一格' }}
      </button>
    </div>

    <div v-if="store.currentCell.value" class="banner info">
      <strong>{{ currentOrdinal }}.</strong>
      {{ STITCH_META[store.currentCell.value.stitch.kind].label }} —
      {{ STITCH_META[store.currentCell.value.stitch.kind].hint }}，
      落在行前第
      {{ store.currentCell.value.consumeStart }}<template
        v-if="store.currentCell.value.consumeEnd > store.currentCell.value.consumeStart"
      >–{{ store.currentCell.value.consumeEnd }} 针(并针连吃两针)</template>
      <template v-else> 针</template>
    </div>
    <div v-else class="banner success">本行已读完, 点「进入下一行」继续</div>

    <ol class="read-list" style="margin-top: 10px">
      <li
        v-for="(cell, i) in order"
        :key="cell.key"
        :class="{ 'is-current': store.currentCell.value?.key === cell.key }"
        @click="jumpTo(cell)"
      >
        <span class="ord-no">{{ i + 1 }}</span>
        <span
          :style="{
            color: `var(--${cell.stitch.kind === 'DEC' ? 'red' : cell.stitch.kind === 'INC' ? 'green' : 'accent'})`,
            fontWeight: 700,
          }"
        >{{ STITCH_META[cell.stitch.kind].glyph }}</span>
        <span>{{ narration[i]?.replace(/^\d+\.\s/, '') }}</span>
      </li>
    </ol>
  </div>
</template>

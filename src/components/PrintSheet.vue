<script setup lang="ts">
import { inject } from 'vue'
import { rowNarration } from '../engine/engine'
import { STITCH_META } from '../engine/stitch'
import { STORE_KEY } from '../injection'

const store = inject(STORE_KEY)!

const today = new Date().toLocaleDateString('zh-CN')
</script>

<template>
  <div class="print-only print-sheet">
    <h2>{{ store.doc.value.name }} · 逐行读法</h2>
    <div class="print-meta">
      <span>织法: {{ store.doc.value.mode === 'flat' ? '往返织(逐行换向)' : '顺向织(始终从左向右)' }}</span>
      <span>起针: {{ store.doc.value.castOn }} 针</span>
      <span>每侧边针: {{ store.doc.value.edge }} 针(左右各一份, 只算一遍)</span>
      <span>整段花样重复: {{ store.doc.value.repeat }} 份(行内有单独调整的以各行标注为准)</span>
      <span>已采用试改: {{ store.committedEdits.value.length }} 处</span>
      <span>打印日期: {{ today }}</span>
    </div>

    <div v-for="row in store.workingBuild.value.rows" :key="row.source.id" class="print-row">
      <div class="print-row-head">
        第 {{ row.rowIndex + 1 }} 行({{ row.dir === 'ltr' ? '从左向右读 →' : '从右向左读 ←' }})
        · 重复 {{ row.repeat }} 份 · 边针每侧 {{ store.doc.value.edge }} 针
        · 行前 {{ row.before }} 针, 用 {{ row.needed }} 针, 剩 {{ Math.max(row.before - row.needed, 0) }} 针
        · 行后 {{ row.after }} 针
        <span v-if="row.issues.some((i) => i.level === 'error')" style="color: #dc2626">
          【对不上: {{ row.issues.filter((i) => i.level === 'error').map((i) => i.message).join('；') }}】
        </span>
      </div>
      <div class="print-mini-grid">
        <span
          v-for="cell in row.cells"
          :key="cell.key"
          :class="['mini-cell', `kind-${cell.stitch.kind}`]"
          :title="`吃第 ${cell.consumeStart}${cell.consumeEnd > cell.consumeStart ? '–' + cell.consumeEnd : ''} 针`"
        >{{ STITCH_META[cell.stitch.kind].glyph }}</span>
      </div>
      <ol>
        <li v-for="(line, i) in rowNarration(row)" :key="i">{{ line.replace(/^\d+\.\s/, '') }}</li>
      </ol>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { DiffEntry, TranscriptEntry } from '../types'
import { SOURCE_LABEL } from '../types'

defineProps<{
  rows: TranscriptEntry[]
  titles: Record<string, string>
  diffMode: boolean
}>()

const emit = defineEmits<{
  focusCard: [cardId: string]
}>()

const statusText: Record<DiffEntry['status'], string> = {
  new: '新增',
  removed: '消失',
  moved: '挪位',
  unchanged: '未变',
}

function onKey(e: KeyboardEvent, cardId: string): void {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    emit('focusCard', cardId)
  }
}
</script>

<template>
  <ol class="transcript-list" aria-label="按阅读顺序听到的文字">
    <li
      v-for="(row, i) in rows"
      :key="row.key + (diffMode ? (row as DiffEntry).status : '')"
      class="transcript-row"
      :class="
        diffMode
          ? {
              'row-new': (row as DiffEntry).status === 'new',
              'row-removed': (row as DiffEntry).status === 'removed',
              'row-moved': (row as DiffEntry).status === 'moved',
            }
          : {}
      "
      tabindex="0"
      role="button"
      :aria-label="`第 ${i + 1} 条，${row.role}，${row.spoken || (row.skipped ? '装饰图跳过' : '空名称')}，回车定位到卡片`"
      @click="emit('focusCard', row.cardId)"
      @keydown="onKey($event, row.cardId)"
    >
      <span class="idx">{{ String(i + 1).padStart(2, '0') }}</span>
      <span
        class="spoken"
        :class="{ empty: !row.skipped && row.spoken.trim() === '', skipped: row.skipped }"
      >
        <template v-if="row.skipped">（装饰图，跳过不读）</template>
        <template v-else-if="row.spoken.trim() === ''">⚠ 空名称：读不出任何文字</template>
        <template v-else>“{{ row.spoken }}”</template>
      </span>
      <span v-if="diffMode" class="status-pill" :class="(row as DiffEntry).status">
        {{ statusText[(row as DiffEntry).status] }}
      </span>
      <span class="meta-line">
        <span>角色：{{ row.role }}</span>
        <span class="src-pill">来自：{{ SOURCE_LABEL[row.source] }}</span>
        <span>所属：《{{ titles[row.cardId] ?? row.cardId }}》</span>
        <span v-if="row.brokenImage" class="src-pill">图加载失败</span>
      </span>
    </li>
  </ol>
</template>

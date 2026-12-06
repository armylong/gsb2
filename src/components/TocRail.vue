<script setup lang="ts">
import { computed } from 'vue'
import type { Chapter } from '../lib/types'
import type { FolioIndex } from '../lib/folio'
import type { UiState } from '../lib/controller'

const props = defineProps<{
  chapters: Chapter[]
  index: FolioIndex
  ui: UiState
}>()

const emit = defineEmits<{
  (e: 'goto-section', sectionId: string): void
}>()

interface TocRow {
  chapterId: string
  chapterNumber: string
  sectionId: string
  number: string
  title: string
  figureCodes: string[]
  kind: 'plate' | 'stretch'
  shared: boolean
  sample?: string
}

const rows = computed<TocRow[]>(() => {
  const out: TocRow[] = []
  const chapterById = new Map(props.chapters.map((c) => [c.id, c]))
  for (const chapter of props.chapters) {
    for (const section of chapter.sections) {
      const figures = chapter.figures.filter((f) =>
        section.paragraphs.some((p) => p.plateId === f.id),
      )
      const blockId = props.index.sectionBlock.get(section.id) ?? ''
      const block = props.index.blockById.get(blockId)
      out.push({
        chapterId: chapter.id,
        chapterNumber: chapter.number,
        sectionId: section.id,
        number: section.number,
        title: section.title,
        figureCodes: figures.map((f) => f.code),
        kind: block?.kind ?? 'stretch',
        shared: figures.some((f) => (props.index.plateBlock.get(f.id)?.sectionIds.length ?? 0) > 1),
        sample: chapter.sample,
      })
    }
    void chapterById
  }
  return out
})

const currentRowIndex = computed(() =>
  rows.value.findIndex((row) => row.sectionId === props.ui.leftSectionId),
)
const currentChapterId = computed(() => {
  const row = rows.value[currentRowIndex.value]
  return row?.chapterId ?? ''
})

const sampleFlags = computed(() => {
  const flags: { chapterId: string; label: string; afterChapter: string }[] = []
  for (const chapter of props.chapters) {
    if (!chapter.sample) continue
    flags.push({
      chapterId: chapter.id,
      label: chapter.sample === 'shared-plate' ? '共用图版样例' : '连续无图样例',
      afterChapter: chapter.id,
    })
  }
  return flags
})
</script>

<template>
  <aside class="toc" aria-label="目录与当前对应">
    <div class="toc-head">
      <span class="toc-title">目录</span>
      <span class="toc-sub">当前对应</span>
    </div>

    <div class="toc-current-card" data-toc-current>
      <div class="toc-current-line">
        <span class="toc-current-tag left">左</span>
        <span class="toc-current-label" data-current-left>{{ ui.leftLabel }}</span>
      </div>
      <div class="toc-current-arrow" aria-hidden="true">↓</div>
      <div class="toc-current-line">
        <span class="toc-current-tag right">右</span>
        <span
          class="toc-current-label"
          :class="{ muted: ui.rightKind === 'stretch' }"
          data-current-right
        >{{ ui.rightKind === 'stretch' ? '无图区间（无配图）' : ui.rightLabel }}</span>
      </div>
      <div v-if="ui.rightShared" class="toc-current-note">
        共用图版 · 全图第 {{ ui.refOrdinal }} / {{ ui.rightRefCount }} 处
        <template v-if="ui.refSectionCount > 1">
          ，本节第 {{ ui.refSectionOrdinal }} / {{ ui.refSectionCount }} 处
        </template>
      </div>
      <div v-else-if="ui.refSectionCount > 1" class="toc-current-note">
        本节第 {{ ui.refSectionOrdinal }} / {{ ui.refSectionCount }} 处引用
      </div>
    </div>

    <nav class="toc-list">
      <template v-for="(row, i) in rows" :key="row.sectionId">
        <div v-if="i === 0 || rows[i - 1].chapterId !== row.chapterId" class="toc-chapter-band">
          <span class="toc-chapter-num">第 {{ row.chapterNumber }} 章</span>
          <span v-if="row.sample" class="toc-sample-tag">{{ row.sample === 'shared-plate' ? '共用图版' : '连续无图' }}</span>
        </div>
        <button
          type="button"
          class="toc-row"
          :class="{
            current: currentRowIndex === i,
            'no-plate': row.kind === 'stretch',
            shared: row.shared,
          }"
          :data-toc-section="row.sectionId"
          @click="emit('goto-section', row.sectionId)"
        >
          <span class="toc-row-bar" aria-hidden="true"></span>
          <span class="toc-row-num">{{ row.number }}</span>
          <span class="toc-row-body">
            <span class="toc-row-title">{{ row.title }}</span>
            <span class="toc-row-meta">
              <span v-if="row.kind === 'stretch'" class="meta-noplate">无图</span>
              <span v-for="code in row.figureCodes" :key="code" class="meta-figure">{{ code }}</span>
            </span>
          </span>
        </button>
      </template>
    </nav>

    <div class="toc-legend">
      <div><span class="meta-figure">1-A</span> 该节配有线图</div>
      <div><span class="meta-noplate">无图</span> 该节正文没有配图</div>
    </div>
    <div class="toc-hint">点任一小节，两栏同时跳到对应位置。</div>
    <span
      v-for="flag in sampleFlags"
      :key="flag.chapterId"
      class="toc-sample-anchor"
      :data-sample="flag.chapterId"
      :data-sample-label="flag.label"
      aria-hidden="true"
    ></span>
    <span class="toc-current-anchor" :data-current-chapter="currentChapterId" aria-hidden="true"></span>
  </aside>
</template>

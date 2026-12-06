<script setup lang="ts">
import { computed } from 'vue'
import type { Chapter, Paragraph, RawText, Section } from '../lib/types'
import type { UiState } from '../lib/controller'
import { refsForBlock, type FolioIndex } from '../lib/folio'

const props = defineProps<{
  chapters: Chapter[]
  index: FolioIndex
  ui: UiState
}>()

const emit = defineEmits<{
  (e: 'jump', target: { kind: 'section' | 'paragraph' | 'plate'; id: string }): void
}>()

const currentParaKey = computed(() => props.ui.leftKey)
const chapterBlock = computed(() => {
  const map = new Map<string, string>()
  for (const chapter of props.chapters) {
    const first = chapter.sections[0]
    if (first) map.set(chapter.id, props.index.sectionBlock.get(first.id) ?? '')
  }
  return map
})

const sectionBlock = computed(() => {
  const map = new Map<string, string>()
  for (const chapter of props.chapters) {
    for (const section of chapter.sections) {
      map.set(section.id, blockForSection(section))
    }
  }
  return map
})

function blockForSection(section: Section): string {
  return props.index.sectionBlock.get(section.id) ?? ''
}

function blockForParagraph(paragraph: Paragraph): string {
  return props.index.paraBlock.get(paragraph.id) ?? ''
}

type XRefPart = { xref: true; kind: 'section' | 'paragraph' | 'plate'; targetId: string; text: string; crossChapter?: boolean }

function isXRef(part: RawText): part is XRefPart {
  return typeof part === 'object' && 'xref' in part
}

function onXRef(part: XRefPart): void {
  emit('jump', { kind: part.kind, id: part.targetId })
}

const sharedCodes = computed(() => {
  const map = new Map<string, string[]>()
  for (const chapter of props.chapters) {
    for (const section of chapter.sections) {
      const codes: string[] = []
      for (const p of section.paragraphs) {
        if (!p.plateId) continue
        const figure = chapter.figures.find((f) => f.id === p.plateId)
        if (figure?.shared) codes.push(figure.code)
      }
      map.set(section.id, [...new Set(codes)])
    }
  }
  return map
})

function sectionFigureCount(section: Section): number {
  return new Set(section.paragraphs.map((p) => p.plateId).filter(Boolean)).size
}

function figureCode(plateId: string | undefined): string {
  if (!plateId) return ''
  for (const chapter of props.chapters) {
    const figure = chapter.figures.find((f) => f.id === plateId)
    if (figure) return figure.code
  }
  return plateId.toUpperCase()
}

function refOrdinalFor(paragraph: Paragraph): number {
  if (!paragraph.plateId) return 0
  const refs = refsForBlock(props.index, `plate:${paragraph.plateId}`)
  return refs.findIndex((a) => a.paragraphId === paragraph.id) + 1
}

function refTotalFor(paragraph: Paragraph): number {
  if (!paragraph.plateId) return 0
  return props.index.blockRefs.get(`plate:${paragraph.plateId}`)?.length ?? 0
}

function hasNoPlate(section: Section): boolean {
  return sectionFigureCount(section) === 0
}
</script>

<template>
  <div class="pane-body left">
    <div class="pane-head">
      <div class="pane-head-title">
        <span class="rule-tag">A · 正文</span>
        <h2>零件与操作说明</h2>
      </div>
      <p class="pane-head-meta">
        边读正文边对图。右栏图号只出一次，正文里“另见图 x”的地方都可点击。
      </p>
    </div>

    <div class="intro-block">
      <p>
        <span class="x-ref inline-demo">蓝色引用</span>可以跳到别的章节；跳转后可用工具栏的“回退”回到原来的阅读位置，另一栏也会随联动状态复原。
      </p>
    </div>

    <article class="manual">
      <div v-for="chapter in chapters" :key="chapter.id" class="chapter">
        <header
          class="chapter-head"
          :data-anchor="`ch:${chapter.id}`"
          data-anchor-kind="chapter"
          :data-chapter="chapter.id"
          :data-block="chapterBlock.get(chapter.id) ?? ''"
        >
          <div class="chapter-kicker">第 {{ chapter.number }} 章</div>
          <h3 class="chapter-title">{{ chapter.title }}</h3>
          <p v-if="chapter.subtitle" class="chapter-sub">{{ chapter.subtitle }}</p>
          <div v-if="chapter.sample" class="sample-chip">
            <span class="sample-dot"></span>
            {{ chapter.sample === 'shared-plate' ? '共用图版样例' : '连续无图样例' }} · {{ chapter.sampleNote }}
          </div>
        </header>

        <section v-for="section in chapter.sections" :key="section.id" class="section">
          <h4
            class="section-title"
            :data-anchor="`sec:${section.id}`"
            data-anchor-kind="section"
            :data-chapter="chapter.id"
            :data-section="section.id"
            :data-block="sectionBlock.get(section.id) ?? ''"
          >
            <span class="section-num">§{{ section.number }}</span>
            <span class="section-name">{{ section.title }}</span>
            <span v-if="sectionFigureCount(section) > 1" class="section-flag">
              本节对应 {{ sectionFigureCount(section) }} 张图
            </span>
            <span
              v-else-if="sharedCodes.get(section.id)?.length"
              class="section-flag shared"
            >
              共用 {{ sharedCodes.get(section.id)?.join('、') }}
            </span>
            <span v-else-if="hasNoPlate(section)" class="section-flag bare">本节无图</span>
          </h4>

          <p
            v-for="para in section.paragraphs"
            :key="para.id"
            class="para"
            :class="{ 'is-current': currentParaKey === `p:${para.id}` }"
            :data-anchor="`p:${para.id}`"
            data-anchor-kind="paragraph"
            :data-chapter="chapter.id"
            :data-section="section.id"
            :data-para="para.id"
            :data-block="blockForParagraph(para)"
          >
            <span class="para-text">
              <template v-for="(part, i) in para.text" :key="i">
                <span
                  v-if="isXRef(part)"
                  class="x-ref"
                  role="link"
                  tabindex="0"
                  :data-xref="`${part.kind}:${part.targetId}`"
                  :class="{ 'cross-chapter': part.crossChapter }"
                  :title="part.crossChapter ? '跨章节引用：可跳转，并可用回退返回' : '跳转到本图/本节'"
                  @click="onXRef(part)"
                  @keydown.enter.prevent="onXRef(part)"
                ><span v-if="part.crossChapter" class="xref-mark" aria-hidden="true">↗</span>{{ part.text }}</span>
                <template v-else>{{ part }}</template>
              </template>
            </span>
            <span v-if="para.plateId" class="para-ref" :data-para-ref="para.id">
              <template v-if="refTotalFor(para) > 1">
                {{ figureCode(para.plateId) }} · 本图第 {{ refOrdinalFor(para) }}/{{ refTotalFor(para) }} 处
              </template>
              <template v-else>{{ figureCode(para.plateId) }}</template>
            </span>
            <span v-else class="para-noplate" data-noplate>无配图</span>
          </p>

          <div v-if="hasNoPlate(section)" class="noplate-inline">
            <span class="noplate-mark">□</span>
            本节没有示意图。右栏会在无图区间里保留对应的卡片，阅读位置仍然连续。
          </div>
        </section>
      </div>
    </article>

    <footer class="pane-foot">
      <p>说明文字据 GY-17 随机手册整理；图号为线图册原编号。</p>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { Chapter, FolioBlock } from '../lib/types'
import type { UiState } from '../lib/controller'
import { figureForBlock, type FolioIndex } from '../lib/folio'
import PlateArt from './PlateArt.vue'

const props = defineProps<{
  chapters: Chapter[]
  index: FolioIndex
  ui: UiState
}>()

const emit = defineEmits<{
  (e: 'toggle-expand', figureId: string): void
  (e: 'goto-section', sectionId: string): void
  (e: 'jump', target: { kind: 'section' | 'paragraph' | 'plate'; id: string }): void
}>()

const blocks = computed<FolioBlock[]>(() => props.index.blocks)

const sectionById = computed(() => {
  const map = new Map<string, { title: string; number: string }>()
  for (const chapter of props.chapters) {
    for (const section of chapter.sections) {
      map.set(section.id, { title: section.title, number: section.number })
    }
  }
  return map
})

function figureOf(block: FolioBlock) {
  return figureForBlock(props.index, block)
}

function isPlate(block: FolioBlock): block is Extract<FolioBlock, { kind: 'plate' }> {
  return block.kind === 'plate'
}

function isCurrentBlock(block: FolioBlock): boolean {
  return props.ui.rightKey === block.id
}

function isCurrentRef(block: FolioBlock, sectionId: string): boolean {
  return props.ui.leftSectionId === sectionId && isCurrentBlock(block)
}

function isStretchCardCurrent(sectionId: string): boolean {
  return props.ui.rightKind === 'stretch' && props.ui.rightSectionId === sectionId
}

function expanded(figureId: string | undefined): boolean {
  return !!figureId && props.ui.expanded.includes(figureId)
}

function sectionLabel(sectionId: string): string {
  const section = sectionById.value.get(sectionId)
  return section ? `§${section.number}` : '§—'
}

type XRefPart = { xref: true; kind: 'section' | 'paragraph' | 'plate'; targetId: string; text: string }

function isXRef(part: unknown): part is XRefPart {
  return typeof part === 'object' && part !== null && 'xref' in part
}

function onXRef(part: XRefPart): void {
  emit('jump', { kind: part.kind, id: part.targetId })
}

function blockSectionList(block: FolioBlock): string {
  return block.sectionIds.map((id) => `${sectionLabel(id)} ${sectionById.value.get(id)?.title ?? ''}`).join(' · ')
}
</script>

<template>
  <div class="pane-body right">
    <div class="pane-head">
      <div class="pane-head-title">
        <span class="rule-tag">B · 图册</span>
        <h2>示意图册</h2>
      </div>
      <p class="pane-head-meta">
        同一图号只印一次，图下“另见”列出所有引用它的正文小节。
      </p>
    </div>

    <div class="folio-stack">
      <div
        v-for="block in blocks"
        :key="block.id"
        class="folio-block"
        :class="[block.kind, { 'is-current': isCurrentBlock(block) }]"
        :data-block="block.id"
        :data-block-kind="block.kind"
        :data-sections="block.sectionIds.join(',')"
      >
        <template v-if="isPlate(block)">
          <figure class="plate-card">
            <header class="plate-head">
              <span class="plate-code">{{ figureOf(block)?.code }}</span>
              <h3 class="plate-title">{{ figureOf(block)?.title }}</h3>
            </header>

            <PlateArt :art-id="figureOf(block)?.artId ?? ''" />

            <div class="plate-refs">
              <span class="refs-title">另见</span>
              <div class="refs-list">
                <button
                  v-for="(sectionId, idx) in block.sectionIds"
                  :key="sectionId"
                  type="button"
                  class="ref-chip"
                  :class="{ current: isCurrentRef(block, sectionId) }"
                  :data-ref="sectionId"
                  :data-ordinal="idx + 1"
                  @click="emit('goto-section', sectionId)"
                >
                  <span class="ref-ordinal">{{ idx + 1 }}</span>
                  <span class="ref-label">{{ sectionLabel(sectionId) }} {{ sectionById.get(sectionId)?.title }}</span>
                </button>
              </div>
              <span v-if="block.sectionIds.length === 1" class="refs-single">仅此一处引用</span>
            </div>

            <button
              type="button"
              class="caption-toggle"
              :aria-expanded="expanded(figureOf(block)?.id)"
              :data-caption-toggle="figureOf(block)?.id"
              @click="emit('toggle-expand', figureOf(block)?.id ?? '')"
            >
              <span class="chev" :class="{ open: expanded(figureOf(block)?.id) }">▸</span>
              {{ expanded(figureOf(block)?.id) ? '收起图注与编号说明' : '展开图注与编号说明' }}
            </button>

            <div
              class="caption-body"
              :class="{ open: expanded(figureOf(block)?.id) }"
              :data-caption-body="figureOf(block)?.id"
            >
              <p class="plate-summary">{{ figureOf(block)?.summary }}</p>
              <div class="caption-text">
                <p v-for="(para, i) in figureOf(block)?.caption ?? []" :key="i">
                  <template v-for="(part, j) in para" :key="j">
                    <span
                      v-if="isXRef(part)"
                      class="x-ref"
                      role="link"
                      tabindex="0"
                      @click="onXRef(part)"
                      @keydown.enter.prevent="onXRef(part)"
                    >{{ part.text }}</span>
                    <template v-else>{{ part }}</template>
                  </template>
                </p>
              </div>
              <ol class="legend-list">
                <li v-for="item in figureOf(block)?.legend ?? []" :key="item.n">
                  <span class="legend-n">{{ item.n }}</span>
                  {{ item.text }}
                </li>
              </ol>
            </div>
          </figure>
        </template>

        <template v-else>
          <section class="stretch-card">
            <header class="stretch-head">
              <span class="stretch-tag">无图区间</span>
              <h3>{{ blockSectionList(block) }}</h3>
            </header>
            <p class="stretch-note">
              这一段正文没有配图。右栏仍按小节顺序保留卡片，读到这里时不会跳走；点击卡片可回到左栏对应小节。
            </p>
            <div class="stretch-cards">
              <div
                v-for="sectionId in block.sectionIds"
                :key="sectionId"
                class="stretch-item"
                :class="{ current: isStretchCardCurrent(sectionId) }"
                :data-stretch-card="sectionId"
                :data-card="sectionId"
              >
                <div class="stretch-item-head">
                  <span class="stretch-num">§{{ sectionById.get(sectionId)?.number }}</span>
                  <span class="stretch-title">{{ sectionById.get(sectionId)?.title }}</span>
                </div>
                <p class="stretch-excerpt">
                  {{ sectionById.get(sectionId)?.title }} 一节没有示意图，正文按操作顺序继续。
                </p>
                <button type="button" class="ref-chip" @click="emit('goto-section', sectionId)">
                  回到左栏 {{ sectionLabel(sectionId) }}
                </button>
              </div>
            </div>
          </section>
        </template>
      </div>
    </div>

    <footer class="pane-foot">
      <p>线图为比例示意，尺寸以随机附带的装配图为准。</p>
    </footer>
  </div>
</template>

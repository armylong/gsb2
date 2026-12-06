<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { DocModel } from '../data/article'
import type { Phase } from '../lib/types'

const props = defineProps<{
  doc: DocModel
  activePartId: string | null
  selectedId: string | null
  headPhases: Record<string, Phase>
}>()

const emit = defineEmits<{
  jump: [partId: string]
  inspect: [partId: string]
}>()

const listRef = ref<HTMLElement | null>(null)

/** 在整个文档内的连续序号，键盘上下移动与点击共用同一套索引。 */
const entryIndex = computed(() => {
  const map = new Map<string, number>()
  let i = 0
  for (const chapter of props.doc.chapters) {
    for (const part of chapter.parts) map.set(part.id, i++)
  }
  return map
})

function entryId(partId: string) {
  return `toc-${partId}`
}

function phaseOf(partId: string): Phase | undefined {
  return props.headPhases[`${partId}-h2`]
}

function focusSibling(index: number, step: number) {
  const entries = Array.from(listRef.value?.querySelectorAll<HTMLButtonElement>('.toc-entry') ?? [])
  if (!entries.length) return
  const next = (index + step + entries.length) % entries.length
  entries[next]?.focus()
}

function onKey(event: KeyboardEvent, partId: string, index: number) {
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault()
      focusSibling(index, 1)
      break
    case 'ArrowUp':
      event.preventDefault()
      focusSibling(index, -1)
      break
    case 'Home':
      event.preventDefault()
      focusSibling(index, -index)
      break
    case 'End':
      event.preventDefault()
      focusSibling(index, 1e6)
      break
    case 'Enter':
      event.preventDefault()
      if (event.shiftKey) emit('inspect', partId)
      else emit('jump', partId)
      break
    case ' ':
      event.preventDefault()
      emit('jump', partId)
      break
    default:
      break
  }
}

async function scrollIntoViewOnFocus(index: number) {
  await nextTick()
  const entries = Array.from(listRef.value?.querySelectorAll<HTMLButtonElement>('.toc-entry') ?? [])
  entries[index]?.scrollIntoView({ block: 'nearest' })
}
</script>

<template>
  <section class="panel panel-toc" aria-labelledby="toc-title">
    <header class="panel-head">
      <h2 id="toc-title">大纲</h2>
      <p class="panel-sub">↑↓ 选条目，Enter 跳转，Shift+Enter 选中标题检查</p>
    </header>

    <nav ref="listRef" class="toc" aria-label="小节大纲">
      <div v-for="chapter in doc.chapters" :key="chapter.id" class="toc-chapter">
        <p class="toc-chapter-label">{{ chapter.eyebrow }}</p>
        <ul role="list">
          <li v-for="(part, pi) in chapter.parts" :key="part.id">
            <button
              :id="entryId(part.id)"
              type="button"
              class="toc-entry"
              :class="{
                'is-active': activePartId === part.id,
                'is-selected': selectedId === part.id + '-h2',
              }"
              :aria-current="activePartId === part.id ? 'true' : undefined"
              @click="emit('jump', part.id)"
              @keydown="onKey($event, part.id, entryIndex.get(part.id) ?? 0)"
              @focus="scrollIntoViewOnFocus(entryIndex.get(part.id) ?? 0)"
            >
              <span class="toc-index mono">{{ pi + 1 }}</span>
              <span class="toc-title">{{ part.title }}</span>
              <span
                v-if="phaseOf(part.id)"
                class="toc-dot"
                :class="`toc-dot--${phaseOf(part.id)}`"
                :title="`当前状态：${phaseOf(part.id)}`"
                aria-hidden="true"
              />
            </button>
          </li>
        </ul>
      </div>
    </nav>
  </section>
</template>

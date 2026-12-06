<script setup lang="ts">
import type { Token, WordToken } from '../engine/types'

const props = defineProps<{
  modelValue: string
  tokens: Token[]
  selectedTokenId: string | null
  pushedTokenId: string | null
  overflowTokenIds: Set<string>
}>()

const emit = defineEmits<{
  'update:modelValue': [v: string]
  selectToken: [id: string]
}>()

function classOf(t: WordToken): string {
  const cls = ['src-word']
  if (t.id === props.selectedTokenId) cls.push('is-selected')
  if (t.id === props.pushedTokenId) cls.push('is-pushed')
  if (props.overflowTokenIds.has(t.id)) cls.push('is-overflow')
  if (t.unbreakable) cls.push('is-unbreakable')
  return cls.join(' ')
}

function onInput(e: Event): void {
  emit('update:modelValue', (e.target as HTMLTextAreaElement).value)
}

function onScroll(e: Event): void {
  const ta = e.target as HTMLTextAreaElement
  const overlay = ta.parentElement?.querySelector<HTMLElement>('.editor-overlay')
  if (overlay) {
    overlay.scrollTop = ta.scrollTop
    overlay.scrollLeft = ta.scrollLeft
  }
}

function onWordClick(id: string, e: MouseEvent): void {
  e.stopPropagation()
  emit('selectToken', id)
}
</script>

<template>
  <section class="source-pane">
    <header class="pane-head">
      <h2>源文编辑</h2>
      <p class="hint">点文中的词可在右侧两栏定位；直接修改文字会重新排版。</p>
    </header>
    <div class="editor-wrap">
      <div class="editor-overlay" aria-hidden="false">
        <template v-for="t in tokens" :key="t.id">
          <span
            v-if="t.kind === 'word'"
            :class="classOf(t)"
            role="button"
            :title="`源文偏移 ${t.start}–${t.end}`"
            @click="onWordClick(t.id, $event)"
            >{{ t.text }}</span
          ><span v-else class="src-space">{{ t.text }}</span>
        </template>
      </div>
      <textarea
        :value="modelValue"
        spellcheck="false"
        wrap="soft"
        @input="onInput"
        @scroll="onScroll"
      ></textarea>
    </div>
  </section>
</template>

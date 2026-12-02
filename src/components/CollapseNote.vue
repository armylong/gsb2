<script setup lang="ts">
import { computed } from 'vue'
import type { FoldData } from '../types'
import { ui, toggleFold } from '../stores/ui'
import { hideToolbar } from '../stores/toolbar'

const props = defineProps<{ fold: FoldData }>()

const open = computed(() => ui.expandedFolds.has(props.fold.id))

/** 折叠按钮（鼠标 / 键盘都会走到这里）：先收起旧工具条，再切换展开 */
function onToggle(): void {
  hideToolbar()
  toggleFold(props.fold.id)
}
</script>

<template>
  <section class="collapse-note" :class="{ 'is-open': open }" :data-fold-id="fold.id">
    <button
      type="button"
      class="collapse-head"
      :aria-expanded="open"
      :aria-controls="`fold-body-${fold.id}`"
      @click="onToggle"
    >
      <span class="collapse-caret" aria-hidden="true">
        <svg viewBox="0 0 12 12" width="10" height="10"><path d="M3 1.5 9 6l-6 4.5z" fill="currentColor" /></svg>
      </span>
      <span class="collapse-title">{{ fold.title }}</span>
      <span class="collapse-state">{{ open ? '收起 ▲' : '展开 ▼' }}</span>
    </button>
    <div
      :id="`fold-body-${fold.id}`"
      class="collapse-body"
      :class="{ open }"
      role="region"
      :aria-label="fold.title"
    >
      <div class="collapse-inner">
        <div class="collapse-content">
          <slot />
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { BlockData } from '../types'
import { registerBlock, unregisterBlock } from '../lib/selection'
import HighlightedText from './HighlightedText.vue'

const props = defineProps<{ block: BlockData }>()

const rootEl = ref<HTMLElement | null>(null)

function setRef(el: unknown): void {
  rootEl.value = el instanceof HTMLElement ? el : null
}

onMounted(() => {
  if (rootEl.value) {
    registerBlock({
      id: props.block.id,
      el: rootEl.value,
      foldId: props.block.foldId,
      loc: props.block.loc
    })
  }
})

onBeforeUnmount(() => {
  unregisterBlock(props.block.id)
})
</script>

<template>
  <component
    :is="block.tag ?? 'p'"
    :ref="setRef"
    :data-block-id="block.id"
    :data-fold-id="block.foldId ?? undefined"
    tabindex="-1"
    class="text-block"
    :class="{ 'tb-nowrap': block.nowrap }"
  >
    <HighlightedText :block-id="block.id" :text="block.text" />
  </component>
</template>

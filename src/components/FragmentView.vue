<script setup lang="ts">
import { computed, provide, ref } from 'vue'
import { fragmentTokens, SEL_KEY, type FNode, type Fragment } from '../fragments'
import { tokenDisplay } from '../store'
import type { Mode, ResMap } from '../theme/resolve'
import FNodeView from './FNodeView.vue'

const props = defineProps<{
  fragment: Fragment
  res: ResMap
  mode: Mode
}>()

function findInitial(node: FNode, path: string): string | null {
  if (node.initialSelected) return path
  for (let i = 0; i < (node.children?.length ?? 0); i++) {
    const hit = findInitial(node.children![i], `${path}.${i}`)
    if (hit) return hit
  }
  return null
}

const selected = ref<string | null>(findInitial(props.fragment.root, '0'))
provide(SEL_KEY, {
  selected,
  select: (p: string) => {
    selected.value = p
  },
})

const staleHere = computed(() =>
  fragmentTokens(props.fragment).filter((t) => tokenDisplay(props.res, props.mode, t).stale),
)
</script>

<template>
  <div class="fragment">
    <div class="frag-title">
      {{ fragment.title }}
      <span v-if="staleHere.length" class="frag-stale">
        已过期：{{ staleHere.join(', ') }}（显示上次有效颜色）
      </span>
    </div>
    <FNodeView :node="fragment.root" :res="res" :mode="mode" path="0" />
  </div>
</template>

<style scoped>
.fragment {
  margin-bottom: 14px;
}
.frag-title {
  font-size: 12px;
  color: #888;
  margin-bottom: 6px;
  display: flex;
  gap: 8px;
  align-items: baseline;
  flex-wrap: wrap;
}
.frag-stale {
  color: #c02525;
  font-size: 11px;
}
</style>

<script setup lang="ts">
import { computed } from 'vue'
import type { PrintScope } from '../composables/useProofState'
import type { Volume } from '../lib/imposition'
import PagePanel from './PagePanel.vue'

const props = defineProps<{
  volumes: Volume[]
  scope: PrintScope
}>()

/** 防御性兜底:scope 可能在打印对话框被取消、afterprint 未触发时残留 */
const validScope = computed(() => {
  const { scope, volumes } = props
  if (scope.kind === 'none') return null
  const vol = volumes[scope.volume]
  if (!vol) return null
  if (scope.kind === 'volume') return scope
  if (!vol.sheets[scope.sheet]) return null
  return scope
})

function sidesOf(vol: Volume) {
  return vol.sheets.flatMap((s) => [
    { sheet: s.indexInVolume + 1, side: s.front },
    { sheet: s.indexInVolume + 1, side: s.back },
  ])
}
</script>

<template>
  <div class="print-area" aria-hidden="true">
    <template v-if="validScope?.kind === 'volume'">
      <template
        v-for="item in sidesOf(volumes[validScope.volume])"
        :key="`${item.sheet}-${item.side.side}`"
      >
        <section class="print-side" :data-sheet="item.sheet" :data-side="item.side.side">
          <PagePanel :panel="item.side.left" />
          <PagePanel :panel="item.side.right" />
        </section>
      </template>
    </template>
    <template v-else-if="validScope?.kind === 'sheet'">
      <template
        v-for="side in [
          volumes[validScope.volume].sheets[validScope.sheet].front,
          volumes[validScope.volume].sheets[validScope.sheet].back,
        ]"
        :key="side.side"
      >
        <section class="print-side" :data-side="side.side">
          <PagePanel :panel="side.left" />
          <PagePanel :panel="side.right" />
        </section>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { locateAnnotation, proposalDiff, requestFocus, setPreviewSource, findParagraph } from '../store'

const props = defineProps<{ paragraphId: string; proposalId: string }>()

const changes = computed(() => proposalDiff(props.paragraphId, props.proposalId) ?? [])
const visible = computed(() => changes.value.filter((c) => c.kind !== 'same'))
const counts = computed(() => ({
  added: changes.value.filter((c) => c.kind === 'added').length,
  removed: changes.value.filter((c) => c.kind === 'removed').length,
  changed: changes.value.filter((c) => c.kind === 'changed').length,
}))

function onRowClick(c: { kind: string; annotationId?: string; start: number; end: number }) {
  const found = findParagraph(props.paragraphId)
  if (!found) return
  if (c.annotationId) {
    setPreviewSource('mine')
    locateAnnotation(props.paragraphId, c.annotationId)
  } else {
    requestFocus({ docId: found.doc.id, paragraphId: props.paragraphId, start: c.start, end: c.end, source: 'diff' })
  }
}
</script>

<template>
  <div class="diff-list">
    <div class="diff-summary">
      <span>与当前标法相比：</span>
      <span v-if="counts.added" class="diff-pill added">新增 {{ counts.added }}</span>
      <span v-if="counts.removed" class="diff-pill removed">删除 {{ counts.removed }}</span>
      <span v-if="counts.changed" class="diff-pill changed">读音修改 {{ counts.changed }}</span>
      <span v-if="visible.length === 0" class="diff-pill added">两处标法一致</span>
    </div>

    <button
      v-for="(c, i) in visible"
      :key="i"
      class="diff-row"
      :title="c.annotationId ? '点击在左侧定位当前标注' : '点击在左侧定位该文字'"
      @click="onRowClick(c)"
    >
      <span class="diff-tag" :class="c.kind">{{ c.kind === 'added' ? '新增' : c.kind === 'removed' ? '删除' : '改音' }}</span>
      <span class="diff-body">
        <span class="diff-cover">「{{ c.cover }}」</span>
        <template v-if="c.kind === 'changed'">
          <span class="diff-reading-old">{{ c.oldReading }}</span>
          <span class="diff-arrow">→</span>
          <span class="diff-reading-new">{{ c.newReading }}</span>
        </template>
        <template v-else-if="c.kind === 'added'">
          <span class="diff-reading-new">{{ c.newReading }}</span>
        </template>
        <template v-else>
          <span class="diff-reading-old">{{ c.oldReading }}</span>
        </template>
        <div class="diff-hint">点击在左侧编辑器定位这段文字</div>
      </span>
    </button>
  </div>
</template>

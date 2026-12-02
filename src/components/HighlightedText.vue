<script setup lang="ts">
import { computed } from 'vue'
import type { Annotation, HighlightColor } from '../types'
import { annotationsForBlock } from '../stores/annotations'
import { ui } from '../stores/ui'

const props = defineProps<{
  blockId: string
  text: string
}>()

interface Piece {
  key: number
  text: string
  ann: Annotation | null
  color: HighlightColor | null
  ids: string[]
  flash: boolean
  active: boolean
}

/**
 * 把整块纯文本按所有覆盖它的标注边界切成原子片段，
 * 每段渲染成普通文本或 <mark>。偏移来自稳定的数据模型，
 * 所以标注增删、折叠展开、宽度变化都只是重新切分，不影响锚点。
 */
const pieces = computed<Piece[]>(() => {
  const anns = annotationsForBlock(props.blockId)
  if (anns.length === 0) {
    return [{ key: 0, text: props.text, ann: null, color: null, ids: [], flash: false, active: false }]
  }

  const boundaries = new Set<number>([0, props.text.length])
  const ranges: { ann: Annotation; start: number; end: number }[] = []
  for (const ann of anns) {
    for (const seg of ann.segments) {
      if (seg.blockId !== props.blockId) continue
      const s = Math.max(0, seg.start)
      const e = Math.min(props.text.length, seg.end)
      if (e <= s) continue
      boundaries.add(s)
      boundaries.add(e)
      ranges.push({ ann, start: s, end: e })
    }
  }

  const points = Array.from(boundaries).sort((a, b) => a - b)
  const result: Piece[] = []
  let key = 0
  for (let i = 0; i < points.length - 1; i++) {
    const s = points[i]
    const e = points[i + 1]
    if (e <= s) continue
    const covering = ranges.filter((r) => r.start <= s && r.end >= e)
    if (covering.length === 0) {
      result.push({ key: key++, text: props.text.slice(s, e), ann: null, color: null, ids: [], flash: false, active: false })
      continue
    }
    // 重叠时以最新一条标注的颜色为准，同时保留全部 id 供脉冲 / 定位
    const primary = covering.reduce((a, b) => (b.ann.createdAt > a.ann.createdAt ? b : a)).ann
    const ids = covering.map((r) => r.ann.id)
    result.push({
      key: key++,
      text: props.text.slice(s, e),
      ann: primary,
      color: primary.color,
      ids,
      flash: ui.flashAnnotationId != null && ids.includes(ui.flashAnnotationId),
      active: ui.activeAnnotationId != null && ids.includes(ui.activeAnnotationId)
    })
  }
  return result
})
</script>

<template>
  <template v-for="p in pieces" :key="p.key">
    <mark
      v-if="p.ann"
      class="hl"
      :class="[`hl-${p.color}`, { 'hl-flash': p.flash, 'hl-active': p.active }]"
      :data-ann-id="p.ann.id"
      :data-ann-ids="p.ids.join(' ')"
    >{{ p.text }}</mark>
    <template v-else>{{ p.text }}</template>
  </template>
</template>

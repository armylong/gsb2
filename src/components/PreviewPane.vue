<script setup lang="ts">
import { onMounted, onUpdated, ref } from 'vue'
import type { ClusterInfo, FontSpec } from '../lib/relay'

const props = defineProps<{
  clusters: ClusterInfo[]
  fontById: (id: string) => FontSpec | undefined
  cssFontFamily: string
  weight: number
  selected: number | null
  changedClusters: Set<number>
  changedLines: Set<number>
}>()

const emit = defineEmits<{
  select: [clusterIndex: number]
  lines: [lines: string[]]
}>()

const root = ref<HTMLElement>()
const lineOfCluster = ref<number[]>([])

function styleOf(c: ClusterInfo) {
  if (c.fontId === 'system') return {}
  const f = props.fontById(c.fontId)
  return f ? { background: f.color + '22' } : {}
}

function measure() {
  const el = root.value
  if (!el) return
  const spans = [...el.querySelectorAll<HTMLElement>('[data-ci]')]
  const lines: string[] = []
  const lineOf: number[] = []
  let lastTop: number | null = null
  for (const s of spans) {
    const top = s.offsetTop
    if (lastTop === null || Math.abs(top - lastTop) > 2) {
      lines.push(s.textContent ?? '')
      lastTop = top
    } else {
      lines[lines.length - 1] += s.textContent ?? ''
    }
    lineOf[Number(s.dataset.ci)] = lines.length - 1
  }
  lineOfCluster.value = lineOf
  emit('lines', lines)
}

onMounted(measure)
onUpdated(measure)
</script>

<template>
  <div
    ref="root"
    class="preview"
    :style="{ fontFamily: cssFontFamily, fontWeight: weight }"
  >
    <span
      v-for="c in clusters"
      :key="c.index"
      :data-ci="c.index"
      class="cluster"
      :class="{
        sys: c.fontId === 'system',
        mixed: c.mixed,
        selected: selected === c.index,
        changed: changedClusters.has(c.index),
        'line-changed': changedLines.has(lineOfCluster[c.index] ?? -1),
      }"
      :style="styleOf(c)"
      @click="emit('select', c.index)"
      >{{ c.text }}</span
    >
  </div>
</template>

<style scoped>
.preview {
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #fff;
  padding: 12px 14px;
  font-size: 22px;
  line-height: 1.9;
  white-space: pre-wrap;
  word-break: break-word;
  min-height: 120px;
}
.cluster {
  cursor: pointer;
  border-radius: 3px;
  transition: outline-color 0.2s;
  outline: 1px solid transparent;
}
.cluster:hover {
  outline: 1px solid #94a3b8;
}
.cluster.sys {
  background: repeating-linear-gradient(45deg, #e2e8f0 0 4px, #f1f5f9 4px 8px);
}
.cluster.mixed {
  border-bottom: 2px dotted #9333ea;
}
.cluster.selected {
  outline: 2px solid #0f172a;
}
.cluster.changed {
  animation: flash 1.6s ease-out 1;
  box-shadow: 0 0 0 2px #f43f5e66;
}
.cluster.line-changed {
  text-decoration: underline wavy #f43f5e 1.5px;
  text-underline-offset: 4px;
}
@keyframes flash {
  0% { box-shadow: 0 0 0 4px #f43f5e; }
  100% { box-shadow: 0 0 0 2px #f43f5e33; }
}
</style>

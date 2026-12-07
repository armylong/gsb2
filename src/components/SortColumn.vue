<script setup lang="ts">
import { computed } from 'vue'
import type { CompareMode, RankedItem } from '../domain/types'
import { modeName } from '../domain/sort'

const props = defineProps<{
  title: string
  mode: CompareMode
  ranked: RankedItem[]
  positionById: Record<string, number>
  selectedIds: string[]
}>()

const emit = defineEmits<{ (e: 'toggle', id: string): void; (e: 'mode', mode: CompareMode): void }>()

const modes: CompareMode[] = ['literal', 'numeric', 'custom']

const moveSummary = computed(() => {
  const moved = props.ranked.filter((r) => r.move !== 0)
  if (!moved.length) return '所有条目均未移动'
  const total = moved.reduce((s, r) => s + Math.abs(r.move), 0)
  return `${moved.length} 项发生移动, 累计位移 ${total}`
})

function moveBadge(move: number) {
  if (move === 0) return { text: '原位', cls: '' }
  return move < 0 ? { text: `↑${Math.abs(move)}`, cls: 'up' } : { text: `↓${move}`, cls: 'down' }
}
</script>

<template>
  <div class="panel">
    <div class="section-head">
      <h2>{{ title }}</h2>
      <select :value="mode" @change="emit('mode', ($event.target as HTMLSelectElement).value as CompareMode)">
        <option v-for="m in modes" :key="m" :value="m">{{ modeName(m) }}</option>
      </select>
    </div>
    <p class="muted" style="margin: 0 0 10px; font-size: 12px">{{ moveSummary }}</p>
    <ul class="sort-list">
      <li
        v-for="row in ranked"
        :key="row.id"
        :class="{ selected: selectedIds.includes(row.id) }"
        @click="emit('toggle', row.id)"
      >
        <span class="pos">{{ row.position + 1 }}</span>
        <span>
          <span class="code-mono">{{ row.code }}</span>
          <span class="muted" style="margin-left: 8px">{{ row.label }}</span>
        </span>
        <span class="badge" :class="moveBadge(row.move).cls">{{ moveBadge(row.move).text }}</span>
      </li>
    </ul>
  </div>
</template>

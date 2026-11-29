<script setup lang="ts">
import { computed } from 'vue'
import { store } from '../store'
import { assessPair } from '../engine/suggest'
import type { PairAssessment } from '../types'

const emit = defineEmits<{ (e: 'mark-independent', p: PairAssessment): void }>()

const excluded = computed(() => {
  const out: PairAssessment[] = []
  const recs = store.records
  for (let i = 0; i < recs.length; i++)
    for (let j = i + 1; j < recs.length; j++) {
      const p = assessPair(store.exercise, recs[i], recs[j])
      if (!p.compatible) out.push(p)
    }
  return out
})
</script>

<template>
  <p v-if="excluded.length === 0" class="empty">没有需要排除的组合。</p>
  <div v-for="p in excluded" :key="p.key" class="pair">
    <div class="pair-head">
      {{ p.aId }} ↔ {{ p.bId }}
      <button class="mini" @click="emit('mark-independent', p)">确认相互独立</button>
    </div>
    <ul>
      <li v-for="(r, i) in p.reasons.filter((x) => x.kind === 'against')" :key="i" class="against">
        ✗ {{ r.text }}
      </li>
    </ul>
  </div>
</template>

<style scoped>
.empty { color: #9ca3af; font-size: 13px; }
.pair { margin: 4px 0; }
.pair-head { font-size: 13px; padding: 3px 0; }
ul { margin: 4px 0 8px; padding-left: 18px; }
li { font-size: 12.5px; margin: 2px 0; }
li.against { color: #b91c1c; }
.mini { margin-left: 8px; font-size: 12px; border: 1px solid #d1d5db; background: #fff; border-radius: 4px; padding: 1px 8px; cursor: pointer; }
</style>

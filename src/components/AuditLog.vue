<script setup lang="ts">
import { useDrillStore } from '../stores/drill'

const store = useDrillStore()

function fmt(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false })
}
</script>

<template>
  <section class="panel">
    <div class="section-title">
      <h3>传送记录(审计)</h3>
      <span class="muted">最新在上,保留最近 120 条</span>
    </div>
    <div class="audit-list">
      <p v-if="!store.audit.length" class="muted">还没有记录。</p>
      <div v-for="e in store.audit" :key="e.id" class="audit-item" :class="e.level">
        <div class="spread">
          <span class="mono muted" style="font-size: 11px">{{ fmt(e.time) }} · #{{ e.opId || '—' }}</span>
        </div>
        <div>{{ e.message }}</div>
      </div>
    </div>
  </section>
</template>

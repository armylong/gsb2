<script setup lang="ts">
/**
 * 实际执行记录。重装模式下每条都可「退回到这一步」——把之后的执行反向撤销。
 */
import { ACTION_LABEL } from '../engine/engine'
import type { HistoryEntry, PracticeMode } from '../engine/types'

defineProps<{
  history: HistoryEntry[]
  mode: PracticeMode
  disassembledCount: number
}>()

const emit = defineEmits<{
  (e: 'rollback', index: number): void
  (e: 'export'): void
}>()
</script>

<template>
  <div class="panel">
    <h2>
      实际执行记录
      <span class="muted">（当前已取出 {{ disassembledCount }} 件）</span>
    </h2>

    <p v-if="history.length === 0" class="muted">还没有实际执行过动作。</p>

    <div v-for="(h, i) in history" :key="h.seq" class="history-row">
      <span class="seq">{{ h.seq }}.</span>
      <span class="step-tag" :class="h.kind === 'remove' ? 'blocked' : 'ok'">
        {{ ACTION_LABEL[h.kind] }}
      </span>
      <strong>{{ h.partName }}</strong>
      <span v-if="h.routeLabel" class="muted">（{{ h.routeLabel }}）</span>
      <span v-if="h.note" class="muted">备注：{{ h.note }}</span>
      <button
        v-if="mode === 'reassemble'"
        class="small ghost"
        style="margin-left: auto"
        @click="emit('rollback', i - 1)"
      >
        退回到这步之前
      </button>
    </div>

    <div style="margin-top: 10px">
      <button class="ghost" :disabled="history.length === 0" @click="emit('export')">
        导出步骤单（Markdown）
      </button>
    </div>
  </div>
</template>

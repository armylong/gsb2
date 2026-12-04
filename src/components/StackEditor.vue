<script setup lang="ts">
import type { FontSpec } from '../lib/relay'
import type { FontStatus } from '../lib/loader'

export interface StackEntry {
  fontId: string
  enabled: boolean
}

const props = defineProps<{
  entries: StackEntry[]
  fonts: FontSpec[]
  statuses: Record<string, FontStatus>
  weight: number
}>()

const emit = defineEmits<{
  move: [index: number, dir: -1 | 1]
  toggle: [index: number]
}>()

const fontOf = (id: string) => props.fonts.find((f) => f.id === id)

const statusLabel = (id: string, enabled: boolean): { text: string; cls: string } => {
  if (!enabled) return { text: '未启用', cls: 'off' }
  const s = props.statuses[id]
  if (s === 'pending') return { text: '加载中…', cls: 'pending' }
  if (s === 'failed') return { text: '加载失败', cls: 'failed' }
  const f = fontOf(id)
  if (f && !f.weights[String(props.weight)]) return { text: `已加载（无 ${props.weight} 字重，以 400 渲染）`, cls: 'warn' }
  return { text: '已加载', cls: 'ok' }
}
</script>

<template>
  <ol class="stack-editor">
    <li v-for="(e, i) in entries" :key="e.fontId" :class="{ disabled: !e.enabled }">
      <span class="dot" :style="{ background: fontOf(e.fontId)?.color }"></span>
      <div class="meta">
        <strong>{{ fontOf(e.fontId)?.family }}</strong>
        <span class="badge" :class="statusLabel(e.fontId, e.enabled).cls">
          {{ statusLabel(e.fontId, e.enabled).text }}
        </span>
      </div>
      <div class="ops">
        <button :disabled="i === 0" title="上移（更优先）" @click="emit('move', i, -1)">↑</button>
        <button :disabled="i === entries.length - 1" title="下移" @click="emit('move', i, 1)">↓</button>
        <label class="switch">
          <input type="checkbox" :checked="e.enabled" @change="emit('toggle', i)" />
          {{ e.enabled ? '启用' : '停用' }}
        </label>
      </div>
    </li>
  </ol>
</template>

<style scoped>
.stack-editor {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #fff;
}
li.disabled {
  opacity: 0.55;
}
.dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  flex: none;
}
.meta {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 13px;
}
.badge {
  font-size: 11px;
}
.badge.ok { color: #059669; }
.badge.pending { color: #d97706; }
.badge.failed { color: #dc2626; }
.badge.warn { color: #b45309; }
.badge.off { color: #64748b; }
.ops {
  display: flex;
  align-items: center;
  gap: 4px;
}
.ops button {
  width: 24px;
  height: 24px;
  border: 1px solid #cbd5e1;
  background: #f8fafc;
  border-radius: 6px;
  cursor: pointer;
}
.ops button:disabled {
  opacity: 0.35;
  cursor: default;
}
.switch {
  font-size: 12px;
  color: #475569;
  display: flex;
  align-items: center;
  gap: 3px;
}
</style>

<script setup lang="ts">
/**
 * 草案：保存一份走错的试走（连同真实拆装位置、队列、备注、模式），
 * 之后可以回来改；备注挂在动作 uid 上，重排后仍跟原动作。
 */
import { ref } from 'vue'
import type { Draft } from '../engine/types'

defineProps<{ drafts: Draft[] }>()

const emit = defineEmits<{
  (e: 'save', name: string): void
  (e: 'load', id: string): void
  (e: 'delete', id: string): void
}>()

const name = ref('')

function fmt(ts: number) {
  return new Date(ts).toLocaleString('zh-CN', { hour12: false })
}
</script>

<template>
  <div class="panel">
    <h2>草案存档</h2>
    <div style="display: flex; gap: 8px; flex-wrap: wrap">
      <input v-model="name" type="text" placeholder="草案名字，如：正面硬抽路线" style="flex: 1; min-width: 160px" />
      <button class="primary" @click="emit('save', name); name = ''">保存当前草案</button>
    </div>

    <p v-if="drafts.length === 0" class="muted" style="margin-top: 10px">
      没有存档。走岔了的时候先存一份，再回来调整队列顺序。
    </p>

    <div v-for="d in drafts" :key="d.id" class="draft-row">
      <div class="draft-name">{{ d.name }}</div>
      <div class="muted">
        {{ fmt(d.savedAt) }} · {{ d.mode === 'disassemble' ? '拆卸模式' : '重装模式' }} ·
        队列 {{ d.queue.length }} 步 · 已执行 {{ d.history.length }} 步
      </div>
      <div style="margin-top: 6px; display: flex; gap: 6px">
        <button class="small" @click="emit('load', d.id)">回来改</button>
        <button class="small danger" @click="emit('delete', d.id)">删除</button>
      </div>
    </div>
  </div>
</template>

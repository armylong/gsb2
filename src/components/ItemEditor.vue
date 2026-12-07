<script setup lang="ts">
import { ref } from 'vue'
import type { Item } from '../domain/types'

defineProps<{ items: Item[] }>()

const emit = defineEmits<{
  (e: 'add', code: string, label: string): void
  (e: 'update', id: string, patch: Partial<Pick<Item, 'code' | 'label'>>): void
  (e: 'remove', id: string): void
}>()

const newCode = ref('')
const newLabel = ref('')

function submit() {
  if (!newCode.value.trim()) return
  emit('add', newCode.value.trim(), newLabel.value.trim() || '未命名')
  newCode.value = ''
  newLabel.value = ''
}
</script>

<template>
  <div class="panel">
    <div class="section-head">
      <h2>演示素材(自编编号 + 短标签)</h2>
      <span class="muted" style="font-size: 12px">共 {{ items.length }} 项, 编号可含中文、前导零与中间空格</span>
    </div>

    <div class="row" style="margin-bottom: 12px">
      <input v-model="newCode" placeholder="编号, 如 R2修订 / R 10" style="width: 200px" @keyup.enter="submit" />
      <input v-model="newLabel" placeholder="短标签" style="width: 200px" @keyup.enter="submit" />
      <button class="primary small" :disabled="!newCode.trim()" @click="submit">新增条目</button>
    </div>

    <table>
      <thead>
        <tr>
          <th style="width: 50px">录入</th>
          <th>编号(可改名, 身份不变)</th>
          <th>短标签</th>
          <th style="width: 60px"></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="item in items" :key="item.id">
          <td class="pos">{{ item.entryIndex + 1 }}</td>
          <td>
            <input
              :value="item.code"
              class="code-mono"
              style="width: 180px"
              @input="emit('update', item.id, { code: ($event.target as HTMLInputElement).value })"
            />
          </td>
          <td>
            <input
              :value="item.label"
              style="width: 220px"
              @input="emit('update', item.id, { label: ($event.target as HTMLInputElement).value })"
            />
          </td>
          <td><button class="danger small" @click="emit('remove', item.id)">删</button></td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

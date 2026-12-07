<script setup lang="ts">
import { ref } from 'vue'
import type { Relation, RelationCheck } from '../domain/types'

defineProps<{
  relations: Relation[]
  check: RelationCheck
  codeOptions: string[]
}>()

const emit = defineEmits<{
  (e: 'add', before: string, after: string): void
  (e: 'remove', id: string): void
}>()

const before = ref('')
const after = ref('')

function submit() {
  if (!before.value || !after.value) return
  emit('add', before.value, after.value)
  before.value = ''
  after.value = ''
}
</script>

<template>
  <div class="panel">
    <h2>人工先后关系</h2>
    <p class="muted" style="font-size: 12px; margin-top: 0">
      录入"谁应先于谁"。无矛盾时按右列次序做基准拓扑排序, 原有可用排序保留; 互相矛盾时给出最短一圈的具体编号。
    </p>

    <div class="row" style="margin-bottom: 12px">
      <select v-model="before">
        <option value="" disabled>选择靠前的编号</option>
        <option v-for="c in codeOptions" :key="`b-${c}`" :value="c">{{ c }}</option>
      </select>
      <span>应先于</span>
      <select v-model="after">
        <option value="" disabled>选择靠后的编号</option>
        <option v-for="c in codeOptions" :key="`a-${c}`" :value="c">{{ c }}</option>
      </select>
      <button class="primary small" :disabled="!before || !after" @click="submit">录入关系</button>
    </div>

    <table v-if="relations.length">
      <thead>
        <tr>
          <th>靠前</th>
          <th></th>
          <th>靠后</th>
          <th>状态</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="rel in relations" :key="rel.id">
          <td class="code-mono">{{ rel.beforeCode }}</td>
          <td>→</td>
          <td class="code-mono">{{ rel.afterCode }}</td>
          <td>
            <span v-if="check.hasCycle" class="badge warn">存在矛盾环</span>
            <span v-else class="badge" :class="check.satisfied[rel.id] ? 'ok' : 'warn'">
              {{ check.satisfied[rel.id] ? '已满足' : '无法解析' }}
            </span>
          </td>
          <td><button class="danger small" @click="emit('remove', rel.id)">删</button></td>
        </tr>
      </tbody>
    </table>
    <p v-else class="muted">还没有录入关系。</p>

    <div v-if="check.hasCycle" class="cycle-box" style="margin-top: 12px">
      <strong>⚠️ 关系互相矛盾, 最短的一圈:</strong>
      <div class="code-mono" style="margin-top: 6px">
        {{ check.shortestCycle.join(' → ') }} → 回到 {{ check.shortestCycle[0] }}
      </div>
      <p style="margin-bottom: 0; font-size: 12px">
        存在矛盾环时不生成约束序, 两列试算排序保持不变, 请删除环上至少一条关系。
      </p>
    </div>
    <div v-else-if="relations.length" class="ok-box" style="margin-top: 12px">
      关系无矛盾。约束序已在右列基准上满足全部可解析关系, 未涉及的条目保持原排序。
    </div>
  </div>
</template>

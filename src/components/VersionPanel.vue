<script setup lang="ts">
import { ref } from 'vue'
import type { PinnedRow } from '../domain/versions'
import type { PinnedVersion } from '../domain/types'
import { modeName } from '../domain/sort'

defineProps<{
  views: {
    version: PinnedVersion
    rows: PinnedRow[]
    newItems: { id: string; code: string; label: string }[]
  }[]
}>()

const emit = defineEmits<{
  (e: 'pin', name: string, note: string): void
  (e: 'remove', id: string): void
  (e: 'export', id: string | null): void
}>()

const name = ref(`版本 ${new Date().toLocaleDateString('zh-CN')}`)
const note = ref('')
const expanded = ref<string | null>(null)

function pin() {
  emit('pin', name.value || '未命名版本', note.value)
  note.value = ''
}

function statusText(status: PinnedRow['status']): string {
  return status === 'renamed' ? '已更名' : status === 'removed' ? '已删除' : '一致'
}
</script>

<template>
  <div class="panel">
    <h2>固定版本与导出</h2>
    <p class="muted" style="font-size: 12px; margin-top: 0">
      试算满意后固定一个版本。之后新增或更名条目只影响包含它的版本对照: 相同显示名按条目 id 身份对应, 快照次序不被改写。
    </p>

    <div class="row" style="margin-bottom: 14px">
      <input v-model="name" placeholder="版本名" style="width: 220px" />
      <input v-model="note" placeholder="备注(可选)" style="width: 280px" />
      <button class="primary small" @click="pin">固定当前右列次序</button>
      <button class="small" @click="emit('export', null)">导出当前试算为 Markdown</button>
    </div>

    <table v-if="views.length">
      <thead>
        <tr>
          <th>版本</th>
          <th>固定时间</th>
          <th>比较方式</th>
          <th>条目数</th>
          <th>对照状态</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        <template v-for="view of views" :key="view.version.id">
          <tr>
            <td><strong>{{ view.version.name }}</strong></td>
            <td>{{ view.version.createdAt }}</td>
            <td>{{ modeName(view.version.mode) }}</td>
            <td>{{ view.rows.length }}</td>
            <td>
              <span v-if="view.rows.some((r) => r.status === 'removed')" class="badge warn">含已删除</span>
              <span v-else-if="view.rows.some((r) => r.status === 'renamed')" class="badge" style="background: #fff4e0; color: #b45309">含更名</span>
              <span v-else class="badge ok">全部一致</span>
              <span v-if="view.newItems.length" class="badge">另有 {{ view.newItems.length }} 项新增(不在本版本)</span>
            </td>
            <td>
              <button class="small" @click="expanded = expanded === view.version.id ? null : view.version.id">
                {{ expanded === view.version.id ? '收起' : '查看对照' }}
              </button>
              <button class="small" @click="emit('export', view.version.id)">导出</button>
              <button class="danger small" @click="emit('remove', view.version.id)">删版本</button>
            </td>
          </tr>
          <tr v-if="expanded === view.version.id">
            <td colspan="6">
              <table>
                <thead>
                  <tr>
                    <th style="width: 50px">位次</th>
                    <th>快照编号</th>
                    <th>当前编号</th>
                    <th>快照标签</th>
                    <th>当前标签</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row of view.rows" :key="row.id">
                    <td class="pos">{{ row.position + 1 }}</td>
                    <td class="code-mono">{{ row.snapshotCode }}</td>
                    <td class="code-mono">{{ row.currentCode ?? '—' }}</td>
                    <td>{{ row.snapshotLabel }}</td>
                    <td>{{ row.currentLabel ?? '—' }}</td>
                    <td><span class="status-tag" :class="row.status">{{ statusText(row.status) }}</span></td>
                  </tr>
                </tbody>
              </table>
              <p v-if="view.newItems.length" class="muted" style="font-size: 12px; margin-top: 8px">
                新增且不影响本次序的条目:
                <span v-for="(n, i) in view.newItems" :key="n.id">
                  <span class="code-mono">{{ n.code }}</span
                  >{{ i < view.newItems.length - 1 ? '、' : '' }}
                </span>
              </p>
            </td>
          </tr>
        </template>
      </tbody>
    </table>
    <p v-else class="muted">还没有固定版本。</p>
  </div>
</template>

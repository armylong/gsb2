<script setup lang="ts">
import { computed } from 'vue'
import { useDrillStore } from '../stores/drill'
import StatusBadge from './StatusBadge.vue'

const store = useDrillStore()

const pending = computed(() => store.pendingTasks)
const uncertainLive = computed(() =>
  store.tasks.filter(
    (t) =>
      !t.superseded &&
      !t.detached &&
      t.status === 'uncertain' &&
      store.activeManuscript.entries.some((e) => e.attachmentId === t.attachmentId),
  ),
)
const allOpen = computed(() => [...pending.value, ...uncertainLive.value])

function fileNameOf(taskId: string): string {
  const task = store.taskById(taskId)
  const att = store.attachmentById(task?.attachmentId ?? null)
  return att?.content.fileName ?? '未知附件'
}
</script>

<template>
  <section class="panel">
    <div class="section-title">
      <h3>未完成项</h3>
      <span class="muted">切走再回来仍可辨认,可逐笔继续或取消</span>
    </div>

    <p v-if="!allOpen.length" class="empty-slot">当前稿件没有未完成的传送。</p>

    <div v-else class="grid" style="gap: 8px">
      <div v-for="t in allOpen" :key="t.id" class="history-item">
        <div class="spread">
          <strong>{{ fileNameOf(t.id) }}</strong>
          <StatusBadge :status="t.status" />
        </div>
        <p class="muted mono" style="margin: 4px 0; font-size: 11px">
          {{ t.sentChunks }}/{{ t.totalChunks }} 片 · 操作 #{{ t.opId }}
          <template v-if="t.lastError"> · {{ t.lastError }}</template>
        </p>
        <div class="row">
          <button
            v-if="t.status === 'uncertain'"
            class="tiny primary"
            @click="store.reconcileTask(t.id)"
          >
            对账确认
          </button>
          <button
            v-if="['failed', 'cancelled'].includes(t.status)"
            class="tiny primary"
            @click="store.retryTask(t.id)"
          >
            继续这笔
          </button>
          <button
            v-if="!['confirmed', 'cancelled'].includes(t.status)"
            class="tiny danger"
            @click="store.cancelTask(t.id)"
          >
            取消
          </button>
        </div>
      </div>

      <div class="row" style="margin-top: 4px">
        <button class="primary" :disabled="!pending.length" @click="store.continuePending()">
          一键继续全部未完成
        </button>
      </div>
    </div>
  </section>
</template>

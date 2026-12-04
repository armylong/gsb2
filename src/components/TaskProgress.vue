<script setup lang="ts">
import { computed } from 'vue'
import type { UploadTask } from '../models'
import { useDrillStore } from '../stores/drill'
import StatusBadge from './StatusBadge.vue'

const props = defineProps<{ task: UploadTask }>()
const store = useDrillStore()

const percent = computed(() =>
  props.task.totalChunks ? Math.round((props.task.sentChunks / props.task.totalChunks) * 100) : 0,
)

const barClass = computed(() => {
  if (props.task.status === 'uncertain') return 'progress uncertain'
  if (props.task.status === 'failed') return 'progress failed'
  if (props.task.status === 'confirmed') return 'progress confirmed'
  return 'progress'
})

const canRetry = computed(() =>
  ['failed', 'cancelled'].includes(props.task.status) && !props.task.superseded,
)
</script>

<template>
  <div class="grid" style="gap: 6px">
    <div class="spread">
      <StatusBadge :status="props.task.status" :detached="props.task.detached" />
      <span class="muted mono" style="font-size: 12px">
        {{ props.task.sentChunks }}/{{ props.task.totalChunks }} 片 · {{ percent }}%
        <template v-if="props.task.serverFileId"> · {{ props.task.serverFileId }}</template>
      </span>
    </div>

    <div :class="barClass">
      <span :style="{ width: `${percent}%` }" />
    </div>

    <p v-if="props.task.status === 'uncertain'" class="toast-note" style="margin: 0; padding: 6px 10px">
      最后回执丢失:先对账确认服务端收没收到,再决定是否重传。
    </p>
    <p v-else-if="props.task.lastError" class="muted" style="margin: 0; font-size: 12px; color: var(--red)">
      {{ props.task.lastError }}
    </p>

    <div v-if="!props.task.superseded" class="row">
      <button
        v-if="props.task.status === 'uncertain'"
        class="tiny primary"
        @click="store.reconcileTask(props.task.id)"
      >
        对账确认
      </button>
      <button
        v-if="canRetry"
        class="tiny primary"
        @click="store.retryTask(props.task.id)"
      >
        {{ props.task.serverMissing ? '从头重传' : `从第 ${props.task.sentChunks + 1} 片续传` }}
      </button>
      <button
        v-if="!['confirmed', 'cancelled'].includes(props.task.status)"
        class="tiny danger"
        @click="store.cancelTask(props.task.id)"
      >
        取消这一笔
      </button>
      <span v-if="props.task.detached" class="badge detached">结果仅留档,不影响当前位置</span>
    </div>
    <p v-else class="muted" style="margin: 0; font-size: 12px">本任务已被重试顶替,仅作历史留存。</p>
  </div>
</template>

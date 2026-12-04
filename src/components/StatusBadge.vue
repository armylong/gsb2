<script setup lang="ts">
import type { TaskStatus } from '../models'

const props = defineProps<{ status: TaskStatus; detached?: boolean }>()

const TEXT: Record<TaskStatus, string> = {
  waiting: '等待中',
  uploading: '进行中',
  confirmed: '已确认',
  failed: '失败',
  uncertain: '回执丢失',
  cancelled: '已取消',
}
</script>

<template>
  <span class="badge" :class="[props.status, { detached: props.detached }]">
    <span class="dot" />
    {{ TEXT[props.status] }}<template v-if="props.detached"> · 已脱钩</template>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useDrillStore } from '../stores/drill'
import StatusBadge from './StatusBadge.vue'

const store = useDrillStore()

/** 脱钩或被顶替的旧任务:迟到的完成结果留在这里,不影响当前槽位 */
const history = computed(() =>
  store.tasks
    .filter((t) => t.detached || t.superseded)
    .sort((a, b) => b.updatedAt - a.updatedAt),
)

function fileNameOf(attachmentId: string): string {
  return store.attachmentById(attachmentId)?.content.fileName ?? '已移除附件'
}

function hashOf(attachmentId: string): string {
  return store.attachmentById(attachmentId)?.content.contentHash ?? '—'
}
</script>

<template>
  <section class="panel">
    <div class="section-title">
      <h3>脱钩 / 被替换的旧任务</h3>
      <span class="muted">迟到结果只留档,不改变当前位置</span>
    </div>

    <p v-if="!history.length" class="empty-slot">
      还没有删换在途附件的场景。试着在传送进行中替换或移除一格。
    </p>

    <div v-else class="grid" style="gap: 8px">
      <div v-for="t in history" :key="t.id" class="history-item">
        <div class="spread">
          <strong>{{ fileNameOf(t.attachmentId) }}</strong>
          <StatusBadge :status="t.status" :detached="t.detached" />
        </div>
        <p class="muted mono" style="margin: 4px 0; font-size: 11px">
          指纹 {{ hashOf(t.attachmentId) }} · {{ t.sentChunks }}/{{ t.totalChunks }} 片 · #{{ t.opId }}
          <template v-if="t.serverFileId"> · 服务端 {{ t.serverFileId }}</template>
        </p>
        <p v-if="t.superseded" class="muted" style="margin: 0; font-size: 11px">已被重试任务顶替。</p>
      </div>
    </div>
  </section>
</template>

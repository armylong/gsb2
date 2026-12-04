<script setup lang="ts">
import { computed } from 'vue'
import { SLOT_DEFS, SLOT_ORDER } from '../constants'
import { useDrillStore } from '../stores/drill'

const store = useDrillStore()
const rows = computed(() => store.confirmedChecklist)
</script>

<template>
  <section class="panel">
    <div class="section-title">
      <h3>完成检查单</h3>
      <span class="muted">只列已确认、且仍挂在当前稿件槽位上的内容</span>
    </div>

    <p v-if="!rows.length" class="empty-slot">还没有已确认的附件。</p>

    <div v-else class="grid" style="gap: 8px">
      <div v-for="row in rows" :key="row.entry.entryId" class="checklist-row">
        <img
          v-if="row.attachment?.content.kind === 'image'"
          class="thumb"
          :src="row.attachment.content.payload"
          :alt="row.attachment.content.fileName"
        />
        <div v-else class="text-card">文字说明</div>
        <div style="flex: 1; min-width: 0">
          <div class="spread">
            <strong>{{ row.attachment?.content.fileName }}</strong>
            <span class="badge confirmed">{{ SLOT_DEFS[row.entry.slot].label }} · 第 {{ row.entry.position + 1 }} 格</span>
          </div>
          <p class="muted" style="margin: 2px 0; font-size: 12px">{{ row.attachment?.content.caption }}</p>
          <p class="hash mono" style="margin: 2px 0; font-size: 11px">
            指纹 {{ row.attachment?.content.contentHash }} · 服务端 {{ row.task?.serverFileId }}
          </p>
        </div>
      </div>
      <p class="muted" style="font-size: 12px; margin: 4px 0 0">
        共 {{ rows.length }} 份已确认,顺序与上方槽位的{{ SLOT_ORDER.map((s) => SLOT_DEFS[s].label).join('、') }}一一对应。
      </p>
    </div>
  </section>
</template>

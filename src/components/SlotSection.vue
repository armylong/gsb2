<script setup lang="ts">
import { computed, ref } from 'vue'
import type { SlotKind } from '../models'
import { SLOT_DEFS } from '../constants'
import { useDrillStore } from '../stores/drill'
import AddContentForm from './AddContentForm.vue'
import TaskProgress from './TaskProgress.vue'

const props = defineProps<{ slot: SlotKind; manuscriptId: string }>()
const store = useDrillStore()
const def = SLOT_DEFS[props.slot]
const replacingId = ref<string | null>(null)

const rows = computed(() =>
  store.entriesOf(props.manuscriptId, props.slot).map((entry) => {
    const attachment = store.attachmentById(entry.attachmentId)
    const task = attachment ? store.taskOf(attachment.id) : undefined
    return { entry, attachment, task }
  }),
)
const full = computed(() => store.slotIsFull(props.manuscriptId, props.slot))
</script>

<template>
  <section class="slot-card">
    <div class="spread">
      <div>
        <h3>{{ def.label }}</h3>
        <span class="muted" style="font-size: 12px">{{ def.hint }}</span>
      </div>
      <span class="badge cap-badge" :class="full ? 'cap-full' : 'cap-open'">
        {{ rows.length }} / {{ def.max }}
      </span>
    </div>

    <div v-if="!full">
      <AddContentForm :slot="props.slot" mode="add" />
    </div>
    <p v-else class="muted" style="margin: 0; font-size: 12px">
      位置已满:可在某一格上“替换”,或先“移除”腾出位置。
    </p>

    <p v-if="!rows.length" class="empty-slot" style="margin: 0">
      暂无内容 —— 上方生成一份{{ def.accept === 'image' ? '配图' : '说明' }}试试
    </p>

    <div v-for="row in rows" :key="row.entry.entryId" class="grid" style="gap: 8px">
      <div v-if="row.attachment" class="entry-row" :class="{ 'detached-warn': row.task?.detached }">
        <img
          v-if="row.attachment.content.kind === 'image'"
          class="thumb"
          :src="row.attachment.content.payload"
          :alt="row.attachment.content.fileName"
        />
        <div v-else class="text-card">文字说明</div>

        <div style="flex: 1; min-width: 0">
          <div class="spread">
            <strong>{{ row.attachment.content.fileName }}</strong>
            <span class="muted mono" style="font-size: 11px">
              第 {{ row.entry.position + 1 }} 格
            </span>
          </div>
          <p class="muted" style="margin: 2px 0; font-size: 12px">
            {{ row.attachment.content.caption }}
          </p>
          <p class="hash mono" style="margin: 2px 0; font-size: 11px">
            指纹 {{ row.attachment.content.contentHash }}
            · {{ row.attachment.content.size }} B
          </p>

          <TaskProgress v-if="row.task" :task="row.task" />

          <div class="row" style="margin-top: 8px">
            <button
              class="tiny"
              @click="replacingId = replacingId === row.entry.entryId ? null : row.entry.entryId"
            >
              {{ replacingId === row.entry.entryId ? '收起替换' : '替换这一格' }}
            </button>
            <button class="tiny danger" @click="store.removeEntry(row.entry.entryId)">移除</button>
          </div>

          <div v-if="replacingId === row.entry.entryId" style="margin-top: 8px">
            <AddContentForm
              :slot="props.slot"
              mode="replace"
              :entry-id="row.entry.entryId"
              @created="() => { replacingId = null }"
            />
            <p class="muted" style="font-size: 11px; margin: 6px 0 0">
              替换会让旧附件脱钩:旧传送若稍后才完成,记录仍留在审计与历史里,当前格按新文件走。
            </p>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

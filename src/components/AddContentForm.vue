<script setup lang="ts">
import { ref } from 'vue'
import type { ContentBlob, SlotKind } from '../models'
import { makeImage, makeText } from '../services/contentFactory'
import { useDrillStore } from '../stores/drill'

const props = defineProps<{
  slot: SlotKind
  mode: 'add' | 'replace'
  entryId?: string
}>()

const emit = defineEmits<{ created: [blob: ContentBlob] }>()

const store = useDrillStore()
const isImage = props.slot !== 'credit'
const fileName = ref(isImage ? 'photo.png' : 'credit.txt')
const caption = ref(isImage ? '现场配图' : '出处:资料照片由受访者提供')
const error = ref('')

function submit(): void {
  error.value = ''
  const name = fileName.value.trim() || (isImage ? 'photo.png' : 'credit.txt')
  const blob = isImage
    ? makeImage(props.slot, name, caption.value || name)
    : makeText(name, caption.value || '一份出处说明')

  if (props.mode === 'replace' && props.entryId) {
    store.replaceEntry(props.entryId, blob)
  } else {
    if (store.slotIsFull(store.activeManuscript.id, props.slot)) {
      error.value = '该位置已满,请先移除或替换'
      return
    }
    const err = store.addEntry(props.slot, blob)
    if (err) {
      error.value = err
      return
    }
  }
  emit('created', blob)
}
</script>

<template>
  <div class="inline-form">
    <label class="field" style="min-width: 130px">
      文件名(可重名)
      <input v-model="fileName" :placeholder="isImage ? 'photo.png' : 'credit.txt'" />
    </label>
    <label class="field" style="flex: 1; min-width: 180px">
      {{ isImage ? '画面说明 / 图注' : '出处说明文字' }}
      <input v-model="caption" />
    </label>
    <button class="primary" style="align-self: flex-end" @click="submit">
      生成并{{ props.mode === 'replace' ? '替换此格' : isImage ? '加入配图' : '加入说明' }}
    </button>
    <span v-if="error" style="color: var(--red); font-size: 12px">{{ error }}</span>
  </div>
</template>

<script setup lang="ts">
import BaseDialog from './BaseDialog.vue'

withDefaults(
  defineProps<{
    open: boolean
    title?: string
    message: string
    confirmText?: string
    cancelText?: string
    /** 确认按钮的语义色, 默认危险色(放弃改动) */
    danger?: boolean
  }>(),
  {
    title: '请确认',
    confirmText: '确定',
    cancelText: '取消',
    danger: false,
  },
)

const emit = defineEmits<{
  close: []
  confirm: []
}>()
</script>

<template>
  <BaseDialog
    :open="open"
    :kind="'确认框'"
    :title="title"
    @close="emit('close')"
  >
    <p class="confirm-message">{{ message }}</p>
    <template #footer>
      <button type="button" class="btn" data-autofocus @click="emit('close')">
        {{ cancelText }}
      </button>
      <button
        type="button"
        class="btn"
        :class="danger ? 'btn-danger' : 'btn-primary'"
        @click="emit('confirm')"
      >
        {{ confirmText }}
      </button>
    </template>
  </BaseDialog>
</template>

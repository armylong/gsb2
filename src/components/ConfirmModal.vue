<script setup lang="ts">
defineProps<{ open: boolean; title: string; confirmText?: string; danger?: boolean }>()
const emit = defineEmits<{ confirm: []; cancel: [] }>()
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="overlay" @click.self="emit('cancel')">
      <div class="modal card" role="dialog" aria-modal="true">
        <h3 style="margin-top: 0">{{ title }}</h3>
        <slot />
        <div class="row" style="justify-content: flex-end; margin-top: 16px">
          <button @click="emit('cancel')">取消</button>
          <button :class="danger ? 'danger' : 'primary'" @click="emit('confirm')">{{ confirmText ?? '确认' }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(15, 23, 42, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 50;
  padding: 20px;
}

.modal {
  width: min(560px, 100%);
  max-height: 80vh;
  overflow: auto;
}
</style>

<script setup lang="ts">
import { state } from '../store'
</script>

<template>
  <div class="toast-host" aria-live="polite">
    <TransitionGroup name="toast">
      <div v-for="t in state.toasts" :key="t.id" class="toast" :class="t.kind">
        <span v-if="t.kind === 'success'">✓</span>
        <span v-else-if="t.kind === 'warn'">⚠</span>
        <span v-else-if="t.kind === 'error'">✕</span>
        <span v-else>ℹ</span>
        <span>{{ t.text }}</span>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toast-enter-active,
.toast-leave-active {
  transition: all 0.22s ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(10px);
}
</style>

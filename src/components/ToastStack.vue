<script setup lang="ts">
import { store } from '../stores/arrange'
import AppIcon from './AppIcon.vue'
</script>

<template>
  <div class="toast-stack" aria-live="polite">
    <TransitionGroup name="toast">
      <div v-for="t in store.state.toasts" :key="t.id" class="toast" :class="`tone-${t.tone}`">
        <span class="t-dot" />
        <span>{{ t.text }}</span>
        <AppIcon v-if="t.tone === 'ok'" name="check" :size="14" style="color: var(--green); margin-left: auto" />
        <AppIcon v-else-if="t.tone === 'warn' || t.tone === 'err'" name="warn" :size="14" style="color: var(--orange); margin-left: auto" />
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toast-enter-active, .toast-leave-active { transition: all 0.25s ease; }
.toast-enter-from { transform: translateX(30px); opacity: 0; }
.toast-leave-to { transform: translateX(30px); opacity: 0; }
</style>

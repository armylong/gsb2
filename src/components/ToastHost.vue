<script setup lang="ts">
import { store } from '../store/review'
import Icon from './Icon.vue'
</script>

<template>
  <div class="toast-host">
    <div v-for="t in store.toasts" :key="t.id" class="toast" :class="t.kind" role="status">
      <span class="t-icon">
        <Icon :name="t.kind === 'success' ? 'check-circle' : t.kind === 'error' ? 'alert' : 'info'" :size="17" />
      </span>
      <span>{{ t.text }}</span>
    </div>
  </div>
</template>

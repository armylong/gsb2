<template>
  <transition name="toast">
    <div v-if="message" class="toast-host" role="status">
      <span>{{ message }}</span>
      <button class="toast-close" @click="$emit('dismiss')">×</button>
    </div>
  </transition>
</template>

<script setup lang="ts">
defineProps<{ message: string | null }>()
defineEmits<{ dismiss: [] }>()
</script>

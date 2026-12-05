<script setup lang="ts">
import { computed } from 'vue'
import { reading } from '../store/console'
import { unreadNewEvents, setFollowing } from '../store/navigation'

const count = computed(() => unreadNewEvents.value.length)
const visible = computed(() => !reading.following)
</script>

<template>
  <transition name="fab-pop">
    <button
      v-if="visible"
      class="follow-fab"
      type="button"
      aria-label="开启跟随新消息并回到底部"
      @click="setFollowing(true)"
    >
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 5v14" />
        <path d="m19 12-7 7-7-7" />
      </svg>
      <span>跟随新消息</span>
      <span v-if="count > 0" class="fab-count">{{ count }}</span>
    </button>
  </transition>
</template>

<style scoped>
.follow-fab {
  position: absolute;
  right: 22px;
  bottom: 22px;
  z-index: 25;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 12px 20px;
  border-radius: 999px;
  background: linear-gradient(145deg, #c24a33, #96321f);
  color: #fdf3e3;
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0.04em;
  box-shadow: var(--shadow-float), inset 0 0 0 1px rgba(253, 243, 227, 0.25);
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}
.follow-fab:hover {
  transform: translateY(-2px);
  box-shadow: 0 16px 36px -10px rgba(147, 48, 30, 0.6), inset 0 0 0 1px rgba(253, 243, 227, 0.3);
}
.follow-fab:active {
  transform: translateY(0);
}
.fab-count {
  min-width: 22px;
  height: 22px;
  padding: 0 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  background: #fdf3e3;
  color: var(--vermilion-deep);
  font-size: 12.5px;
  font-weight: 800;
  font-family: var(--font-mono);
}
.fab-pop-enter-active,
.fab-pop-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.fab-pop-enter-from,
.fab-pop-leave-to {
  opacity: 0;
  transform: translateY(10px) scale(0.96);
}
</style>

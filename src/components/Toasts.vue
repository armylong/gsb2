<script setup lang="ts">
import { reading } from '../store/console'
</script>

<template>
  <div class="toast-host" aria-live="polite" aria-atomic="false">
    <transition-group name="toast">
      <div v-for="t in reading.toasts" :key="t.id" class="toast" :class="t.kind">
        <span class="toast-dot" />
        {{ t.text }}
      </div>
    </transition-group>
  </div>
</template>

<style scoped>
.toast-host {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  z-index: 130;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  pointer-events: none;
  width: max-content;
  max-width: min(92vw, 620px);
}
.toast {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 10px 18px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.5;
  color: #f6ecd4;
  background: rgba(38, 32, 22, 0.94);
  box-shadow: var(--shadow-float);
  border: 1px solid rgba(240, 230, 207, 0.18);
  text-align: center;
}
.toast.success {
  background: linear-gradient(145deg, #2f6b4f, #24523d);
  border-color: rgba(226, 240, 231, 0.25);
}
.toast-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #e0b45c;
  flex: none;
}
.toast.success .toast-dot {
  background: #8fe0b4;
}
.toast-enter-active {
  transition: opacity 0.22s ease, transform 0.22s ease;
}
.toast-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.toast-enter-from {
  opacity: 0;
  transform: translateY(14px) scale(0.97);
}
.toast-leave-to {
  opacity: 0;
  transform: translateY(8px) scale(0.98);
}
</style>

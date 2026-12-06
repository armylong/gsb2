<script setup lang="ts">
import { watch, ref, onBeforeUnmount } from 'vue'
import { lab } from '../lab/labStore'

const visible = ref(false)
let hideTimer: ReturnType<typeof setTimeout> | null = null

watch(
  () => lab.toast?.id,
  () => {
    if (!lab.toast) return
    visible.value = true
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      visible.value = false
    }, 5200)
  },
)

onBeforeUnmount(() => {
  if (hideTimer) clearTimeout(hideTimer)
})
</script>

<template>
  <Transition name="toast-pop">
    <div
      v-if="visible && lab.toast"
      :key="lab.toast.id"
      class="stage-toast"
      :class="`stage-toast--${lab.toast.tone}`"
      role="status"
      aria-live="polite"
    >
      <svg v-if="lab.toast.tone === 'warn'" viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
        <path
          d="M12 3l9.5 16.5h-19L12 3zm0 6v4.5m0 2.6v.2"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      <svg v-else-if="lab.toast.tone === 'success'" viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
        <path d="M20 6L9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <svg v-else viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2" />
        <path d="M12 11v5m0-8v.2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
      </svg>
      <span>{{ lab.toast.message }}</span>
    </div>
  </Transition>
</template>

<style scoped>
.stage-toast {
  position: absolute;
  top: 14px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 80;
  max-width: calc(100% - 28px);
  width: max-content;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 14px;
  border-radius: 12px;
  font-size: 12.5px;
  line-height: 1.55;
  font-weight: 500;
  box-shadow: 0 12px 32px rgba(16, 24, 40, 0.22);
  pointer-events: none;
}

.stage-toast--info {
  background: #101828;
  color: #ffffff;
}

.stage-toast--success {
  background: #067647;
  color: #ffffff;
}

.stage-toast--warn {
  background: #b54708;
  color: #ffffff;
}

.stage-toast svg {
  flex: none;
  margin-top: 1px;
}

.toast-pop-enter-active,
.toast-pop-leave-active {
  transition: opacity 0.22s ease, transform 0.22s cubic-bezier(0.32, 0.72, 0, 1);
}

.toast-pop-enter-from,
.toast-pop-leave-to {
  opacity: 0;
  transform: translate(-50%, -10px);
}
</style>

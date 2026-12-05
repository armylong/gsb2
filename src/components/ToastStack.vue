<script setup lang="ts">
import Icon from './Icon.vue'
import { dismissToast, store } from '../store/doc'
</script>

<template>
  <Teleport to="body">
    <div class="toast-stack" aria-live="polite" aria-atomic="false">
      <div
        v-for="t in store.toasts"
        :key="t.id"
        class="toast toast-enter"
        :class="`toast--${t.kind}`"
        role="status"
      >
        <span class="toast__icon">
          <Icon :name="t.kind === 'success' ? 'circle-check' : t.kind === 'error' ? 'alert' : 'info'" :size="17" />
        </span>
        <div class="toast__body">
          <p class="toast__title">{{ t.title }}</p>
          <p v-if="t.message" class="toast__msg">{{ t.message }}</p>
          <button
            v-if="t.actionLabel && t.action"
            type="button"
            class="toast__action"
            @click="t.action(); dismissToast(t.id)"
          >
            {{ t.actionLabel }}
          </button>
        </div>
        <button type="button" class="toast__close" aria-label="关闭通知" @click="dismissToast(t.id)">
          <Icon name="close" :size="13" />
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.toast-stack {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 90;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(380px, calc(100vw - 36px));
  pointer-events: none;
}

.toast {
  pointer-events: auto;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 12px 12px 14px;
  border-radius: 12px;
  background: var(--panel);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-lg);
}

.toast--success {
  border-left: 4px solid var(--ok);
}

.toast--error {
  border-left: 4px solid var(--danger);
}

.toast--info {
  border-left: 4px solid var(--brand);
}

.toast__icon {
  flex: none;
  margin-top: 1px;
  display: inline-flex;
}

.toast--success .toast__icon {
  color: var(--ok);
}

.toast--error .toast__icon {
  color: var(--danger);
}

.toast--info .toast__icon {
  color: var(--brand);
}

.toast__body {
  flex: 1;
  min-width: 0;
}

.toast__title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
}

.toast__msg {
  margin: 3px 0 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--ink-soft);
  word-break: break-word;
}

.toast__action {
  margin-top: 7px;
  border: none;
  background: var(--brand-soft);
  color: var(--brand-deep);
  font-size: 12.5px;
  font-weight: 700;
  border-radius: 7px;
  padding: 4px 10px;
  cursor: pointer;
}

.toast__action:hover {
  background: #d8e6f8;
}

.toast__close {
  flex: none;
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--ink-faint);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.toast__close:hover {
  background: var(--bg-grid);
  color: var(--ink);
}
</style>

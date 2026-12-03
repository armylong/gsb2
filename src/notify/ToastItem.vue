<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { Toast } from './types'
import { toastStore } from './store'

const props = defineProps<{ toast: Toast }>()
const emit = defineEmits<{ dismiss: [id: string] }>()

const root = ref<HTMLElement>()

// 鼠标悬停 / 键盘焦点进入:暂停倒计时;离开后接着算剩余时间
const onEnter = () => toastStore.pause(props.toast.id)
const onLeave = (e: MouseEvent | FocusEvent) => {
  // focusout 到同一条提示内部的其他按钮不算离开
  if (e instanceof FocusEvent && root.value?.contains(e.relatedTarget as Node)) return
  toastStore.resume(props.toast.id)
}

const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    e.stopPropagation()
    emit('dismiss', props.toast.id)
  }
}

// 进度条:有限时长的提示显示剩余比例
const pct = ref(100)
let ticker: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  if (!Number.isFinite(props.toast.duration)) return
  ticker = setInterval(() => {
    const t = props.toast
    pct.value = Math.max(0, Math.min(100, (toastStore.currentRemaining(t) / t.duration) * 100))
  }, 100)
})
onBeforeUnmount(() => clearInterval(ticker))

const icon = computed(() => {
  switch (props.toast.kind) {
    case 'success':
      return '✓'
    case 'error':
      return '✕'
    case 'pending':
      return '⏳'
    default:
      return 'ℹ'
  }
})

const runAction = (action: NonNullable<Toast['actions']>[number]) => {
  toastStore.runAction(props.toast, action)
}
</script>

<template>
  <div
    ref="root"
    class="toast"
    :class="[`toast--${toast.kind}`, { 'toast--busy': toast.busy }]"
    role="group"
    :aria-label="`${toast.kind === 'error' ? '错误' : '提示'}:${toast.title}`"
    @mouseenter="onEnter"
    @mouseleave="onLeave"
    @focusin="onEnter"
    @focusout="onLeave"
    @keydown="onKeydown"
  >
    <span class="toast__icon" aria-hidden="true">{{ icon }}</span>
    <div class="toast__content">
      <p class="toast__title">
        {{ toast.title }}
        <span v-if="toast.count > 1" class="toast__count" :aria-label="`重复 ${toast.count} 次`"
          >×{{ toast.count }}</span
        >
      </p>
      <p v-if="toast.body" class="toast__body">{{ toast.body }}</p>
      <div v-if="toast.actions?.length" class="toast__actions">
        <button
          v-for="action in toast.actions"
          :key="action.label"
          type="button"
          class="toast__btn"
          :class="`toast__btn--${action.role}`"
          :disabled="toast.busy"
          @click="runAction(action)"
        >
          {{ toast.busy && action.role === 'retry' ? '重试中…' : action.label }}
        </button>
      </div>
    </div>
    <button
      type="button"
      class="toast__close"
      :aria-label="`关闭提示:${toast.title}`"
      @click="emit('dismiss', toast.id)"
    >
      ✕
    </button>
    <div
      v-if="Number.isFinite(toast.duration)"
      class="toast__progress"
      :style="{ width: pct + '%' }"
      aria-hidden="true"
    />
  </div>
</template>

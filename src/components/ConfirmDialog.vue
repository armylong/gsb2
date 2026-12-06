<script setup lang="ts">
/**
 * ConfirmDialog —— 底部弹层内部的确认层（渲染在 BottomSheet 的 #layers 插槽里，
 * 相对面板绝对定位，成为弹层内的“最上层”）。
 *
 * 退出键行为由 overlayStack 统一派发：它比 BottomSheet 晚注册，
 * 所以按 Esc 时先关本层，并把焦点还给打开它的控件（通常是弹层右上角关闭按钮）。
 * 点击“确认”后由父级决定是否连带关闭整个弹层，本层不做焦点还原
 * （父级关弹层时 BottomSheet 会把焦点还给页面触发按钮）。
 */
import { nextTick, ref, watch } from 'vue'
import { pushEscapeLayer } from '../composables/overlayStack'
import { trapTab } from '../utils/reveal'

const props = withDefaults(
  defineProps<{
    open: boolean
    title: string
    message?: string
    confirmText?: string
    cancelText?: string
    tone?: 'default' | 'danger'
    /** 打开后默认聚焦的按钮：cancel 更安全（防止误确认）。 */
    initialFocus?: 'cancel' | 'confirm'
  }>(),
  {
    message: '',
    confirmText: '确认',
    cancelText: '继续填写',
    tone: 'default',
    initialFocus: 'cancel',
  },
)

const emit = defineEmits<{
  'update:open': [value: boolean]
  confirm: []
  cancel: []
}>()

const dialogRef = ref<HTMLElement | null>(null)
const cancelButtonRef = ref<HTMLButtonElement | null>(null)
const confirmButtonRef = ref<HTMLButtonElement | null>(null)
let triggerElement: HTMLElement | null = null
let removeEscapeLayer: (() => void) | null = null

function restoreTriggerFocus(): void {
  const target = triggerElement
  if (target && target.isConnected) {
    target.focus({ preventScroll: true })
  }
  triggerElement = null
}

function closeByCancel(): void {
  emit('update:open', false)
  emit('cancel')
  restoreTriggerFocus()
}

function closeByConfirm(): void {
  emit('update:open', false)
  emit('confirm')
  // 不还原到触发控件：父组件通常会紧接着关闭 BottomSheet，
  // 由 BottomSheet 把焦点还原给页面上的打开按钮。
  triggerElement = null
}

function onBackdropClick(): void {
  closeByCancel()
}

function onKeydown(event: KeyboardEvent): void {
  if (dialogRef.value) trapTab(event, dialogRef.value)
}

watch(
  () => props.open,
  async (open) => {
    if (open) {
      triggerElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
      removeEscapeLayer = pushEscapeLayer(() => closeByCancel())
      document.addEventListener('keydown', onKeydown, true)
      await nextTick()
      const target = props.initialFocus === 'confirm' ? confirmButtonRef.value : cancelButtonRef.value
      target?.focus({ preventScroll: true })
    } else {
      removeEscapeLayer?.()
      removeEscapeLayer = null
      document.removeEventListener('keydown', onKeydown, true)
    }
  },
)
</script>

<template>
  <Transition name="confirm-pop">
    <div
      v-if="open"
      class="confirm-layer"
      role="presentation"
      @click.self="onBackdropClick"
    >
      <div class="confirm-backdrop" @click="onBackdropClick" />
      <div
        ref="dialogRef"
        class="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        :aria-labelledby="`confirm-title-${title}`"
        :aria-describedby="message ? `confirm-msg-${title}` : undefined"
      >
        <div class="confirm-icon" :class="`confirm-icon--${tone}`" aria-hidden="true">
          <svg v-if="tone === 'danger'" viewBox="0 0 24 24" width="22" height="22">
            <path
              d="M12 3l9.5 16.5h-19L12 3zm0 6v4.5m0 2.6v.2"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="22" height="22">
            <path
              d="M12 8v5m0 3.5v.2M10.3 3.9L2.6 17a2 2 0 001.7 3h15.4a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </div>
        <h3 :id="`confirm-title-${title}`" class="confirm-title">{{ title }}</h3>
        <p v-if="message" :id="`confirm-msg-${title}`" class="confirm-message">{{ message }}</p>
        <div class="confirm-actions">
          <button
            ref="cancelButtonRef"
            type="button"
            class="btn btn--ghost confirm-btn"
            data-testid="confirm-cancel"
            @click="closeByCancel"
          >
            {{ cancelText }}
          </button>
          <button
            ref="confirmButtonRef"
            type="button"
            class="btn confirm-btn"
            :class="tone === 'danger' ? 'btn--danger' : 'btn--primary'"
            data-testid="confirm-ok"
            @click="closeByConfirm"
          >
            {{ confirmText }}
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.confirm-layer {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 22px;
}

.confirm-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(16, 24, 40, 0.52);
  border-radius: 22px 22px 0 0;
}

.confirm-dialog {
  position: relative;
  width: 100%;
  max-width: 330px;
  background: #ffffff;
  border-radius: 20px;
  padding: 22px 20px 18px;
  box-shadow: 0 24px 60px rgba(16, 24, 40, 0.3);
  text-align: center;
}

.confirm-icon {
  width: 46px;
  height: 46px;
  margin: 0 auto 12px;
  border-radius: 999px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.confirm-icon--default {
  background: #eff4ff;
  color: #2563eb;
}

.confirm-icon--danger {
  background: #fef3f2;
  color: #d92d20;
}

.confirm-title {
  margin: 0;
  font-size: 16.5px;
  font-weight: 700;
  color: #101828;
}

.confirm-message {
  margin: 8px 0 0;
  font-size: 13.5px;
  line-height: 1.65;
  color: #475467;
}

.confirm-actions {
  margin-top: 18px;
  display: flex;
  gap: 10px;
}

.confirm-btn {
  flex: 1;
  min-height: 44px;
  font-size: 14.5px;
  padding: 0 12px;
}

.confirm-pop-enter-active,
.confirm-pop-leave-active {
  transition: opacity 0.18s ease;
}

.confirm-pop-enter-active .confirm-dialog,
.confirm-pop-leave-active .confirm-dialog {
  transition: transform 0.22s cubic-bezier(0.32, 0.72, 0, 1);
}

.confirm-pop-enter-from,
.confirm-pop-leave-to {
  opacity: 0;
}

.confirm-pop-enter-from .confirm-dialog,
.confirm-pop-leave-to .confirm-dialog {
  transform: scale(0.92) translateY(8px);
}

@media (prefers-reduced-motion: reduce) {
  .confirm-pop-enter-active,
  .confirm-pop-leave-active,
  .confirm-pop-enter-active .confirm-dialog,
  .confirm-pop-leave-active .confirm-dialog {
    transition-duration: 0.01ms !important;
  }
}
</style>

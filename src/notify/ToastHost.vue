<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { toastStore } from './store'
import ToastItem from './ToastItem.vue'

const host = ref<HTMLElement>()
const politeEl = ref<HTMLElement>()
const assertiveEl = ref<HTMLElement>()

/** 焦点进入提示区之前所在的元素,关掉提示后焦点回到这里 */
let focusBeforeHost: HTMLElement | null = null

const onFocusIn = (e: FocusEvent) => {
  if (host.value?.contains(e.target as Node)) return
  focusBeforeHost = e.target as HTMLElement
}

/** 关闭一条提示:若焦点在这条提示里,移到旁边一条,否则回到进入提示区之前的位置 */
const dismiss = async (id: string) => {
  const activeInside =
    host.value && document.activeElement instanceof Node && host.value.contains(document.activeElement)
  toastStore.remove(id)
  if (!activeInside) return
  await nextTick()
  const next = host.value?.querySelector<HTMLElement>('.toast__close')
  if (next) {
    next.focus()
  } else if (focusBeforeHost && document.contains(focusBeforeHost)) {
    focusBeforeHost.focus()
  }
}

// 读屏播报:seq 变化时先清空再写入,保证相同文本也能被重新读到;
// 合并计数不走这里,连续的小提示不会让读屏一遍遍读同一句。
const speak = (el: HTMLElement | undefined, text: string) => {
  if (!el) return
  el.textContent = ''
  requestAnimationFrame(() => {
    if (el) el.textContent = text
  })
}
watch(
  () => toastStore.politeAnnouncement.value,
  (a) => speak(politeEl.value, a.text),
)
watch(
  () => toastStore.assertiveAnnouncement.value,
  (a) => speak(assertiveEl.value, a.text),
)

onMounted(() => {
  document.addEventListener('focusin', onFocusIn)
  document.addEventListener('visibilitychange', toastStore.onVisibilityChange)
})
onBeforeUnmount(() => {
  document.removeEventListener('focusin', onFocusIn)
  document.removeEventListener('visibilitychange', toastStore.onVisibilityChange)
})
</script>

<template>
  <!-- 提示出现不抢焦点:容器不 autofocus、不 trap,仅被动渲染 -->
  <div ref="host" class="toast-host" aria-label="操作提示">
    <TransitionGroup name="toast">
      <ToastItem v-for="t in toastStore.visible" :key="t.id" :toast="t" @dismiss="dismiss" />
    </TransitionGroup>
    <p v-if="toastStore.queue.length" class="toast-host__queued">
      还有 {{ toastStore.queue.length }} 条提示排队中
    </p>
  </div>
  <!-- 读屏专用播报区,视觉上隐藏 -->
  <div ref="politeEl" class="visually-hidden" aria-live="polite" role="status" />
  <div ref="assertiveEl" class="visually-hidden" role="alert" />
</template>

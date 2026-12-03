<script setup lang="ts">
import { inject, ref } from 'vue'
import { PaneContextKey } from '../lib/paneContext'

defineProps<{
  parked: boolean
}>()

const emit = defineEmits<{
  open: [detail: { source: string }]
  move: []
}>()

const ctx = inject(PaneContextKey)!
const navCount = ref(0)

/**
 * 链接的 href 在每次即将点击时动态生成，保证默认导航真实发生（hash 变化），
 * 又不会整页跳转。preventDefault 打开后 hash 不变，可与默认动作对照。
 */
function primeHref(e: PointerEvent | KeyboardEvent): void {
  const a = e.currentTarget as HTMLAnchorElement
  navCount.value += 1
  a.setAttribute('href', `#${ctx.paneId}-link-${navCount.value}-${Date.now()}`)
}

function onLinkClick(e: MouseEvent): void {
  // 不阻止默认动作：是否跳转完全交给配置层的 preventDefault 决定
  ctx.recorder.pushBusiness('链接被点击', `默认导航${e.defaultPrevented ? '已被 preventDefault 取消' : '将发生'}`)
  emit('open', { source: '链接卡片' })
}
</script>

<template>
  <div
    class="card card-link"
    data-layer="card"
    data-name="链接卡片"
    :class="{ 'is-parked': parked }"
  >
    <div class="card-head">
      <span class="card-tag">带链接</span>
      <strong>链接卡片</strong>
      <button
        type="button"
        class="btn btn-move"
        data-name="链接卡片-移走"
        title="把卡片从页面移走（同一 DOM 节点）"
        @click.stop="emit('move')"
      >
        移走 ⇄
      </button>
    </div>
    <p class="card-desc">
      下面是一个真正的 <code>&lt;a href&gt;</code>。默认动作是导航（改 hash）；
      在控件层打开 <code>preventDefault</code>，默认动作取消，但各层监听照常运行。
    </p>
    <div class="card-actions">
      <a
        class="btn btn-link"
        data-layer="control"
        data-name="链接卡片-跳转链接"
        href="#pending"
        @pointerdown="primeHref"
        @keydown="primeHref"
        @click="onLinkClick"
      >
        <span data-internal="链接图标">🔗</span>
        <span data-internal="链接文字">打开外部资源（hash 导航）</span>
      </a>
    </div>
  </div>
</template>

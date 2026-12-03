<script setup lang="ts">
import { inject, ref } from 'vue'
import { PaneContextKey } from '../lib/paneContext'
import { describeElement, phaseOf } from '../lib/recorder'

const props = defineProps<{
  parked: boolean
}>()

const emit = defineEmits<{
  open: [detail: { source: string }]
  toggleFav: [fav: boolean]
  move: []
}>()

const ctx = inject(PaneContextKey)!
const recorder = ctx.recorder

const fav = ref(false)
const openCount = ref(0)

function onCardClick(e: MouseEvent): void {
  // 组件内部固定监听（不可在配置面板修改），与外层 addEventListener 形成对照
  recorder.pushInvocation({
    layer: 'component-internal',
    currentTarget: 'WrappedCard 根节点（组件内部 this.$el）',
    phase: phaseOf(e, e.currentTarget),
    kind: 'dom-listener',
    note: '组件内部固定监听（冒泡）',
  })

  if (e.target instanceof Element && e.target.closest('[data-action="fav"]')) {
    fav.value = !fav.value
    recorder.pushBusiness('收藏切换（组件内部状态）', `fav = ${fav.value}`)
    // Vue 自定义事件走组件树，不经过 DOM 传播路径
    recorder.pushEmit('WrappedCard → 父组件', 'emit("toggleFav")，不经 DOM 冒泡')
    emit('toggleFav', fav.value)
    // 内部协作完成后再截断 DOM：外层配置的卡片层/舞台层监听收不到，卡片也不会误打开
    e.stopPropagation()
    recorder.markInternalStop()
    return
  }

  openCount.value += 1
  recorder.pushBusiness('卡片被打开', `WrappedCard 第 ${openCount.value} 次打开`)
  recorder.pushEmit('WrappedCard → 父组件', 'emit("open")，不经 DOM 冒泡')
  emit('open', { source: 'WrappedCard' })
}

function onFavClick(e: MouseEvent): void {
  // 收藏按钮自己的内部监听先于卡片根监听（更靠近 target，冒泡时先到）
  recorder.pushInvocation({
    layer: 'component-internal',
    currentTarget: describeElement(e.currentTarget as Element),
    phase: phaseOf(e, e.currentTarget),
    kind: 'dom-listener',
    note: '内部按钮监听：只记录，不截断；截断统一由组件根监听完成',
  })
}
</script>

<template>
  <div
    class="card card-wrapped"
    data-layer="card"
    data-name="包裹卡片"
    :class="{ 'is-parked': props.parked }"
    @click="onCardClick"
  >
    <div class="card-head">
      <span class="card-tag">独立组件</span>
      <strong>包裹卡片 WrappedCard</strong>
      <button
        type="button"
        class="btn btn-move"
        data-name="包裹卡片-移走"
        title="把卡片从页面移走（同一 DOM 节点）"
        @click.stop="emit('move')"
      >
        移走 ⇄
      </button>
    </div>
    <p class="card-desc">
      自带固定内部监听，并通过 Vue
      <code>emit</code> 向父组件汇报。点收藏试试：DOM 被截断，但组件事件照样送达。
    </p>
    <div class="card-actions">
      <button
        type="button"
        class="btn btn-fav"
        data-layer="control"
        data-name="包裹卡片-收藏"
        data-action="fav"
        :aria-pressed="fav"
        @click="onFavClick"
      >
        <span class="star" data-internal="星星图标">{{ fav ? '★' : '☆' }}</span>
        <span data-internal="按钮文字">{{ fav ? '已收藏' : '收藏' }}</span>
      </button>
    </div>
  </div>
</template>

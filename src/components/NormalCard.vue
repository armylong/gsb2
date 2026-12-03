<script setup lang="ts">
import { inject, ref } from 'vue'
import { PaneContextKey } from '../lib/paneContext'
import { describeElement, phaseOf } from '../lib/recorder'

defineProps<{
  parked: boolean
}>()

const emit = defineEmits<{
  open: [detail: { source: string }]
  move: []
}>()

const ctx = inject(PaneContextKey)!
const fav = ref(false)

function onCardClick(e: MouseEvent): void {
  if (e.target instanceof Element && e.target.closest('[data-action="fav"]')) {
    // 收藏点击：业务在按钮监听里已处理，这里只负责截断，避免误开卡片
    e.stopPropagation()
    ctx.recorder.markInternalStop()
    return
  }
  ctx.recorder.pushBusiness('卡片被打开', '普通卡片的业务处理（打开详情）')
  emit('open', { source: '普通卡片' })
}

function onFavClick(e: MouseEvent): void {
  // 先记录业务，不在这里截断；让事件继续冒泡到卡片根监听，由根监听统一截断
  fav.value = !fav.value
  ctx.recorder.pushInvocation({
    layer: 'business',
    currentTarget: describeElement(e.currentTarget as Element),
    phase: phaseOf(e, e.currentTarget),
    kind: 'business-handler',
    note: '业务处理：切换收藏（截断在卡片根监听完成，避免误开卡片）',
  })
  ctx.recorder.pushBusiness('收藏切换', `fav = ${fav.value}`)
}
</script>

<template>
  <div
    class="card card-normal"
    data-layer="card"
    data-name="普通卡片"
    :class="{ 'is-parked': parked }"
    @click="onCardClick"
  >
    <div class="card-head">
      <span class="card-tag">普通</span>
      <strong>普通卡片</strong>
      <button
        type="button"
        class="btn btn-move"
        data-name="普通卡片-移走"
        title="把卡片从页面移走（同一 DOM 节点）"
        @click.stop="emit('move')"
      >
        移走 ⇄
      </button>
    </div>
    <p class="card-desc">
      点卡片空白处会打开详情；点收藏按钮原本会连卡片一起打开——这里业务处理里用
      <code>stopPropagation</code> 解决。关掉业务处理之外的配置对比看看差异。
    </p>
    <div class="card-actions">
      <button
        type="button"
        class="btn btn-fav"
        data-layer="control"
        data-name="普通卡片-收藏"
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

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { acceptance, type StageMode } from '../state/acceptance'
import ToggleExample from './examples/ToggleExample.vue'
import MarkerGroupExample from './examples/MarkerGroupExample.vue'
import WarningFieldExample from './examples/WarningFieldExample.vue'
import CurrentListExample from './examples/CurrentListExample.vue'
import LegendMatrix from './LegendMatrix.vue'
import MetricsPanel from './MetricsPanel.vue'

/**
 * 一个视觉栏：完整渲染四类示例 + 图例矩阵 + 本栏实测面板。
 * 两栏共享 acceptance 状态；各自持有独立滚动容器。
 * 窄屏通过 is-active 切换显示（两栏常驻 DOM，不卸载），
 * 切换时恢复各自 scrollTop 与最近聚焦的 data-focus-key 元素。
 */
const props = defineProps<{
  mode: StageMode
  title: string
  subtitle: string
  badge: string
}>()

const rootEl = ref<HTMLElement | null>(null)
const scrollEl = ref<HTMLElement | null>(null)

let savedScrollTop = 0
let lastFocusKey: string | null = null

function onFocusIn(event: FocusEvent) {
  const target = event.target as HTMLElement | null
  const keyEl = target?.closest?.('[data-focus-key]') as HTMLElement | null
  if (keyEl?.dataset.focusKey) lastFocusKey = keyEl.dataset.focusKey
}

function saveScroll() {
  savedScrollTop = scrollEl.value?.scrollTop ?? savedScrollTop
}

watch(
  () => acceptance.stage,
  async (active) => {
    if (active === props.mode) {
      await nextTick()
      // 先恢复滚动，再以 preventScroll 恢复焦点，避免焦点把容器滚走
      if (scrollEl.value) scrollEl.value.scrollTop = savedScrollTop
      if (lastFocusKey && rootEl.value) {
        const target = rootEl.value.querySelector<HTMLElement>(
          `[data-focus-key="${CSS.escape(lastFocusKey)}"]`,
        )
        target?.focus({ preventScroll: true })
      }
    } else {
      saveScroll()
    }
  },
)
</script>

<template>
  <section
    ref="rootEl"
    class="stage"
    :class="[`stage--${mode}`, { 'is-active': acceptance.stage === mode }]"
    :data-stage-root="mode"
    :aria-label="title"
    @focusin="onFocusIn"
  >
    <header class="stage-head">
      <div class="stage-head-text">
        <h2 class="stage-title">
          <span class="stage-title-mark" aria-hidden="true"></span>
          {{ title }}
        </h2>
        <p class="stage-subtitle">{{ subtitle }}</p>
      </div>
      <span class="stage-badge">{{ badge }}</span>
    </header>

    <div ref="scrollEl" class="stage-scroll" @scroll.passive="saveScroll">
      <div class="stage-body">
        <ToggleExample />
        <MarkerGroupExample />
        <WarningFieldExample />
        <CurrentListExample />
        <LegendMatrix />
        <MetricsPanel :root="rootEl" :mode="mode" />
        <footer class="stage-footer">
          <p>
            本栏为 <strong>{{ mode === 'normal' ? '普通视觉令牌' : '系统色关键字模拟' }}</strong>
            渲染；两栏状态来自同一个响应式 store，任一栏操作后另一栏得到相同结果。
          </p>
        </footer>
      </div>
    </div>
  </section>
</template>

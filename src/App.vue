<script setup lang="ts">
import { ref, watch } from 'vue'
import PracticeDraft from './components/PracticeDraft.vue'
import AnnotationPanel from './components/AnnotationPanel.vue'
import ControlBar from './components/ControlBar.vue'
import SelectionToolbar from './components/SelectionToolbar.vue'
import { setupSelectionCapture } from './composables/useSelectionCapture'
import { ui } from './stores/ui'
import { hideToolbar } from './stores/toolbar'

const stageRef = ref<HTMLElement | null>(null)

// 必须在 setup 同步阶段调用，composable 内部才能注册 onBeforeUnmount 清理
setupSelectionCapture(() => stageRef.value)

// 关闭演示面板（右侧列表）时，收起仍悬浮的旧工具条
watch(
  () => ui.panelOpen,
  (open) => {
    if (!open) hideToolbar()
  }
)
</script>

<template>
  <div class="app-shell">
    <header class="topbar" data-toolbar-chrome>
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">练</span>
        <div class="brand-text">
          <h1>练习稿 · 选区工具条</h1>
          <p>Vue 3 + TypeScript 组件 / 真实选区 · 翻转停靠 · 标注回跳</p>
        </div>
      </div>
      <div class="top-actions">
        <span class="top-kbd"><kbd>Alt</kbd>+<kbd>T</kbd> 唤起工具条</span>
        <button
          type="button"
          class="panel-toggle"
          :aria-expanded="ui.panelOpen"
          @click="ui.panelOpen = !ui.panelOpen"
        >
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
            <rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.5" />
            <path d="M10 2.5v11" stroke="currentColor" stroke-width="1.5" />
          </svg>
          <span class="toggle-label">{{ ui.panelOpen ? '收起面板' : '标注面板' }}</span>
        </button>
      </div>
    </header>

    <div class="workspace">
      <main ref="stageRef" class="stage">
        <div class="draft-column" :style="{ '--draft-width': `${ui.draftWidth}px` }">
          <ControlBar />
          <PracticeDraft />
          <p class="stage-foot">
            所有定位均基于真实 Selection / Range 与当前裁剪边界实时计算；可缩放窗口、拖动宽度滑块、滚动各层容器验证。
          </p>
        </div>
      </main>

      <AnnotationPanel v-if="ui.panelOpen" />

      <!-- 窄屏下侧栏为抽屉，遮罩点击即关闭面板（会连带收起工具条） -->
      <div v-if="ui.panelOpen" class="drawer-backdrop" @click="ui.panelOpen = false" />
    </div>

    <SelectionToolbar />

    <Transition name="toast">
      <div v-if="ui.toast" class="toast" role="status" aria-live="polite">{{ ui.toast }}</div>
    </Transition>
  </div>
</template>

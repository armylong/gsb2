<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { useStore } from './store'
import TopBar from './components/TopBar.vue'
import DiffView from './components/DiffView.vue'
import MergeWorkbench from './components/MergeWorkbench.vue'
import ReviewView from './components/ReviewView.vue'
import ResultView from './components/ResultView.vue'

const store = useStore()

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable
}

/**
 * 工作台键盘导航（仅在「合并工作台」页生效）：
 *  j / ↓ 下一个未解决冲突，k / ↑ 上一个未解决冲突。
 *  在输入框里打字时不拦截。
 */
function onKeydown(e: KeyboardEvent): void {
  if (store.activeTab !== 'merge') return
  if (isEditableTarget(e.target)) return
  if (e.key === 'j' || e.key === 'ArrowDown') {
    e.preventDefault()
    store.stepConflict(1)
  } else if (e.key === 'k' || e.key === 'ArrowUp') {
    e.preventDefault()
    store.stepConflict(-1)
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="app-shell">
    <TopBar />
    <main class="app-main">
      <DiffView v-if="store.activeTab === 'diff'" />
      <MergeWorkbench v-else-if="store.activeTab === 'merge'" />
      <ReviewView v-else-if="store.activeTab === 'review'" />
      <ResultView v-else />
    </main>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import DualRulerExample from './examples/DualRulerExample.vue'
import InspectionExample from './examples/InspectionExample.vue'

const routes: Record<string, 'dual' | 'inspect'> = {
  '#/dual': 'dual',
  '#/inspect': 'inspect',
}
const current = ref<'dual' | 'inspect'>(routes[window.location.hash] ?? 'dual')

function syncHash() {
  current.value = routes[window.location.hash] ?? 'dual'
}
onMounted(() => window.addEventListener('hashchange', syncHash))
onBeforeUnmount(() => window.removeEventListener('hashchange', syncHash))

const theme = ref<'light' | 'dark'>(
  window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
)
watch(
  theme,
  (t) => {
    document.documentElement.dataset.theme = t
  },
  { immediate: true },
)
</script>

<template>
  <div class="app">
    <header class="app-header">
      <div>
        <h1>双尺刻度组件 · 线性 / 对数读数对照</h1>
        <p>同一读数在两条尺上按真实数值联动；状态以基准单位（V）保存，换单位不丢值。</p>
      </div>
      <button class="btn theme-toggle" type="button" @click="theme = theme === 'dark' ? 'light' : 'dark'">
        {{ theme === 'dark' ? '切换浅色' : '切换深色' }}
      </button>
    </header>

    <nav class="tabs" aria-label="样例导航">
      <a href="#/dual" :aria-current="current === 'dual' ? 'page' : undefined">样例一 · 双尺联动对照</a>
      <a href="#/inspect" :aria-current="current === 'inspect' ? 'page' : undefined">样例二 · 单尺巡检与可复用链接</a>
    </nav>

    <DualRulerExample v-if="current === 'dual'" />
    <InspectionExample v-else />
  </div>
</template>

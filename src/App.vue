<script setup lang="ts">
import { onMounted, ref } from 'vue'
import DepthAxis from './viz/DepthAxis.vue'
import BoxRack from './viz/BoxRack.vue'
import DetailPanel from './components/DetailPanel.vue'
import CorrectionPanel from './components/CorrectionPanel.vue'
import QueryPanel from './components/QueryPanel.vue'
import { useStore } from './store/useStore'

const store = useStore()
const theme = ref<'light' | 'dark'>(
  window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
)

function applyTheme() {
  document.documentElement.dataset.theme = theme.value
}

function toggleTheme() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark'
  applyTheme()
}

onMounted(applyTheme)
applyTheme()

function confirmReset() {
  if (window.confirm('恢复样例数据并清空全部更正、标记与查询记录？')) {
    store.resetAll()
  }
}
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <h1>岩芯箱 · 钻深对照</h1>
      <span class="sub">箱格按装入顺序排，记录按钻孔深度查 — 本地运行，数据只存本机浏览器</span>
      <div class="toolbar">
        <button @click="toggleTheme">{{ theme === 'dark' ? '切换浅色' : '切换深色' }}</button>
        <button @click="confirmReset">恢复样例</button>
      </div>
    </header>

    <DepthAxis />

    <div class="main-grid">
      <div class="stack">
        <DetailPanel />
        <CorrectionPanel />
      </div>
      <div class="stack">
        <BoxRack />
        <QueryPanel />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import { ui, state, canUndo, canRedo, undo, redo, setView, loadBothExamples, loadExample } from './store'
import EditorView from './views/EditorView.vue'
import CompareView from './views/CompareView.vue'
import ExportView from './views/ExportView.vue'
import DraftsDrawer from './components/DraftsDrawer.vue'

function onKeydown(e: KeyboardEvent) {
  const mod = e.metaKey || e.ctrlKey
  if (!mod) return
  const key = e.key.toLowerCase()
  if (key !== 'z' && key !== 'y') return
  const tag = (e.target as HTMLElement | null)?.tagName
  // 正在表单控件里时把快捷键留给原生文本编辑（提交在失焦/回车时完成）。
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
  e.preventDefault()
  if (key === 'y' || (key === 'z' && e.shiftKey)) redo()
  else undo()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => window.removeEventListener('keydown', onKeydown))

function toggleTheme() {
  ui.theme = ui.theme === 'light' ? 'dark' : 'light'
}

function onToastAction() {
  ui.toast?.action?.()
  ui.toast = null
}
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <div class="brand-mark" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 2c1 4-3 5-3 9a3 3 0 0 0 6 0c0-2-1-3-1-3 2 1 4 3 4 6a6 6 0 0 1-12 0c0-5 5-7 6-12z" />
        </svg>
      </div>
      <div class="brand-text">
        <h1>窑火温程 · 陶艺烧制模拟台</h1>
        <p>Vue 3 + TypeScript 纯前端 · 教学假数据 · 不接设备</p>
      </div>
    </div>

    <nav class="nav-tabs" aria-label="主导航">
      <button class="nav-tab" :class="{ active: ui.view === 'edit' }" @click="setView('edit')">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
        计划编辑
      </button>
      <button class="nav-tab" :class="{ active: ui.view === 'compare' }" @click="setView('compare')">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18" /><path d="M7 15l4-5 3 3 5-7" /></svg>
        双计划对照
      </button>
      <button class="nav-tab" :class="{ active: ui.view === 'export' }" @click="setView('export')">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M9 13h6M9 17h6" /></svg>
        导出 / 草稿
      </button>
    </nav>

    <div class="top-actions">
      <button class="btn btn-icon" :disabled="!canUndo" title="撤销（⌘/Ctrl+Z）" aria-label="撤销" @click="undo">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6" /><path d="M21 17a9 9 0 0 0-15-6.7L3 13" /></svg>
      </button>
      <button class="btn btn-icon" :disabled="!canRedo" title="重做（⌘/Ctrl+Shift+Z）" aria-label="重做" @click="redo">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 7v6h-6" /><path d="M3 17a9 9 0 0 1 15-6.7L21 13" /></svg>
      </button>

      <div class="menu-wrap">
        <button class="btn" :aria-expanded="ui.exampleMenuOpen" @click="ui.exampleMenuOpen = !ui.exampleMenuOpen">
          <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" /><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" /></svg>
          教学示例
          <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="m6 9 6 6 6-6" /></svg>
        </button>
        <template v-if="ui.exampleMenuOpen">
          <div class="menu-overlay" @click="ui.exampleMenuOpen = false"></div>
          <div class="dropdown" role="menu">
            <button role="menuitem" @click="loadBothExamples">
              恢复两份内置示例
              <span class="dd-sub">A 跨午夜 + B 固定时刻冲突（当前修改可撤销）</span>
            </button>
            <div class="dd-sep"></div>
            <button role="menuitem" @click="loadExample('A', 'cross')">
              把计划 A 重置为「跨午夜」例子
              <span class="dd-sub">19:00 起步 · 23:30 / 次日 05:30 双钟面锚点</span>
            </button>
            <button role="menuitem" @click="loadExample('A', 'conflict')">
              把计划 A 换成「固定时刻打架」例子
            </button>
            <div class="dd-sep"></div>
            <button role="menuitem" @click="loadExample('B', 'cross')">
              把计划 B 换成「跨午夜」例子
            </button>
            <button role="menuitem" @click="loadExample('B', 'conflict')">
              把计划 B 重置为「固定时刻打架」例子
              <span class="dd-sub">20:00 起步 · 21:30 锚点被 75 分钟前段越过</span>
            </button>
          </div>
        </template>
      </div>

      <button class="btn" @click="ui.draftsOpen = true">
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" /><path d="M17 21v-8H7v8M7 3v5h8" /></svg>
        草稿箱
        <span v-if="state.drafts.length" class="badge badge-neutral" style="padding: 0 7px">{{ state.drafts.length }}</span>
      </button>

      <button class="btn btn-icon" :title="ui.theme === 'light' ? '切换深色' : '切换浅色'" aria-label="切换主题" @click="toggleTheme">
        <svg v-if="ui.theme === 'light'" class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>
        <svg v-else class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
      </button>
    </div>
  </header>

  <main class="main">
    <EditorView v-show="ui.view === 'edit'" />
    <CompareView v-show="ui.view === 'compare'" />
    <ExportView v-show="ui.view === 'export'" />
  </main>

  <footer style="border-top: 1px solid var(--border); padding: 16px 22px; color: var(--muted); font-size: 12px; text-align: center">
    窑火温程模拟台 · 课堂教学演示：所有温度与时间均为虚构数字，不连接任何窑炉设备，不能用于真实烧制。
    数据仅保存在本机浏览器。
  </footer>

  <DraftsDrawer />

  <div v-if="ui.toast" class="toast" role="status">
    <span>{{ ui.toast.text }}</span>
    <button v-if="ui.toast.actionLabel" class="toast-action" @click="onToastAction">{{ ui.toast.actionLabel }}</button>
  </div>
</template>

<style>
.menu-overlay {
  position: fixed;
  inset: 0;
  z-index: 48;
}
</style>

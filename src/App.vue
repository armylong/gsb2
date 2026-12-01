<script setup lang="ts">
import { onMounted, onBeforeUnmount } from 'vue'
import PatternCanvas from './components/PatternCanvas.vue'
import SidePanel from './components/SidePanel.vue'
import { redo, store, undo, nudgeSelectedPoint, setActiveSize } from './store'
import { SIZE_META, SIZE_ORDER } from './pattern/catalog'

function isEditableTarget(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null
  if (!t) return false
  const tag = t.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable
}

function onKeydown(e: KeyboardEvent): void {
  const mod = e.metaKey || e.ctrlKey
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
    return
  }
  if (mod && e.key.toLowerCase() === 'y') {
    e.preventDefault()
    redo()
    return
  }
  if (!mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    if (isEditableTarget(e)) return
    if (!store.selectedPoint) return
    e.preventDefault()
    const step = e.shiftKey ? 1 : 0.2
    if (e.key === 'ArrowUp') nudgeSelectedPoint(0, -step)
    if (e.key === 'ArrowDown') nudgeSelectedPoint(0, step)
    if (e.key === 'ArrowLeft') nudgeSelectedPoint(-step, 0)
    if (e.key === 'ArrowRight') nudgeSelectedPoint(step, 0)
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div class="brand">
        <svg class="brand-mark" viewBox="0 0 40 40" aria-hidden="true">
          <rect x="1.5" y="1.5" width="37" height="37" rx="9" fill="#22303c" />
          <path d="M12 8 L12 32 M12 8 C18 8 22 11 24 15 C27 21 26 26 22 32 L12 32"
            fill="none" stroke="#f4f1e8" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" />
          <path d="M24 15 L31 12 M24 24 L31 27" stroke="#f59e0b" stroke-width="2" stroke-linecap="round" />
          <circle cx="24" cy="15" r="2.1" fill="#2563eb" />
          <circle cx="22" cy="32" r="2.1" fill="#0d9488" />
        </svg>
        <div>
          <h1>纸样放码 · 缝接检查台</h1>
          <p>虚构上衣 J-01 ｜ 前片 · 后片 · 袖片 ｜ 单位 cm（长度按模型计算，与缩放无关）</p>
        </div>
      </div>

      <div class="header-spacer" />

      <div class="size-switch" role="group" aria-label="当前操作号型">
        <button
          v-for="sid in SIZE_ORDER"
          :key="sid"
          :class="{ active: store.activeSize === sid }"
          @click="setActiveSize(sid)"
          :title="`${SIZE_META[sid].code}；该号型的定位点修正与缝边检查都针对此号`"
        >
          <span class="dot" :style="{ background: SIZE_META[sid].color }" />
          {{ SIZE_META[sid].name }}
        </button>
      </div>

      <div class="header-actions">
        <button class="icon-btn" :disabled="store.historyPast.length === 0" title="撤销 (Ctrl/⌘+Z)" @click="undo">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 14 4 9l5-5" />
            <path d="M4 9h11a5 5 0 0 1 0 10h-3" />
          </svg>
          撤销
        </button>
        <button class="icon-btn" :disabled="store.historyFuture.length === 0" title="重做 (Ctrl/⌘+Shift+Z)" @click="redo">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m15 14 5-5-5-5" />
            <path d="M20 9H9a5 5 0 0 0 0 10h3" />
          </svg>
          重做
        </button>
      </div>
    </header>

    <main class="main-grid">
      <PatternCanvas />
      <SidePanel />
    </main>

    <div class="toast-wrap">
      <Transition name="toast">
        <div v-if="store.toast" :key="store.toast.id" class="toast">{{ store.toast.text }}</div>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
</style>

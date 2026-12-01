<script setup lang="ts">
import { store } from '../stores/arrange'
import AppIcon from './AppIcon.vue'
import type { ViewId } from '../types'

const tabs: Array<{ id: ViewId; label: string; icon: string }> = [
  { id: 'board', label: '安排表', icon: 'board' },
  { id: 'compare', label: '排练 / 演出对照', icon: 'compare' },
  { id: 'sheet', label: '接线表', icon: 'sheet' },
]

function onReset(): void {
  if (window.confirm('恢复内置示例会丢弃当前演出版的所有改动，并清除浏览器本地保存。确定继续吗？')) {
    store.resetToSeed()
  }
}

function fmtTime(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}
</script>

<template>
  <header class="app-topbar no-print">
    <div class="brand">
      <div class="brand-mark">
        <AppIcon name="lamp" :size="23" style="color: var(--amber)" />
      </div>
      <div class="brand-text">
        <div class="brand-title">舞台灯具虚拟接线表</div>
        <div class="brand-sub">Vue 3 + TypeScript · 纯前端试算，不接设备</div>
      </div>
    </div>

    <nav class="tabs" aria-label="视图切换">
      <button
        v-for="t in tabs"
        :key="t.id"
        class="tab"
        :class="{ 'is-active': store.state.view === t.id }"
        @click="store.setView(t.id)"
      >
        <AppIcon :name="t.icon" :size="15" />
        {{ t.label }}
      </button>
    </nav>

    <div class="top-actions">
      <span
        v-if="store.state.savedAt"
        class="save-state"
        :class="{ 'is-restored': store.state.restoredFromLocal }"
        :title="store.state.restoredFromLocal ? '已从浏览器本地恢复' : '已保存到浏览器本地'"
      >
        <span class="dot" />
        {{ store.state.restoredFromLocal ? '本地恢复' : '本地已存' }} {{ fmtTime(store.state.savedAt) }}
      </span>
      <button class="btn btn-ghost btn-sm" title="恢复内置示例数据" @click="onReset">
        <AppIcon name="reset" :size="15" />
        重置示例
      </button>
      <button class="btn btn-cyan btn-sm" @click="store.exportCsv()">
        <AppIcon name="download" :size="15" />
        导出 CSV
      </button>
      <button class="btn btn-primary btn-sm" @click="store.saveNow()">
        <AppIcon name="save" :size="15" />
        保存到本地
      </button>
    </div>
  </header>
</template>

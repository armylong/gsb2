<script setup lang="ts">
import { computed } from 'vue'
import {
  flushNow,
  openProblems,
  pushToast,
  resetSample,
  redo,
  setProblemDrawerOpen,
  state,
  undo,
} from '../store'
import { downloadExportHtml } from '../core/exportHtml'
import { findDoc } from '../store'

const problemCount = computed(() => openProblems().length)
const activeDoc = computed(() => findDoc(state.ui.activeDocId))
const savedLabel = computed(() => {
  if (!state.savedAt) return '草稿待保存'
  const d = new Date(state.savedAt)
  const p = (n: number) => String(n).padStart(2, '0')
  return `已本地保存 ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
})

function onExport() {
  if (!activeDoc.value) {
    pushToast('warn', '请先选择一份稿件')
    return
  }
  downloadExportHtml(activeDoc.value, state.problems)
  pushToast('success', `已导出《${activeDoc.value.title}》带读音稿 HTML`)
}

function onReset() {
  if (window.confirm('将清空当前浏览器里的草稿与全部标注，恢复内置示例稿件。确定继续？')) {
    resetSample()
  }
}

function onSaveNow() {
  flushNow()
  pushToast('success', '草稿已立即保存到本地浏览器')
}
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <div class="brand-mark">音</div>
      <div class="brand-text">
        <div class="brand-title">戏社读音标注台</div>
        <div class="brand-sub">选字注音 · 改稿跟位 · 同事标法对比 · 导出读音稿</div>
      </div>
    </div>

    <div class="topbar-spacer" />

    <button class="save-state" title="立即保存（Ctrl/Cmd+S）" @click="onSaveNow">
      <span class="save-dot" />
      {{ savedLabel }}
    </button>

    <div class="topbar-actions">
      <button class="btn btn-sm" :disabled="!state.canUndo" title="撤销（Ctrl/Cmd+Z）：文字与标注位置一起还原" @click="undo">
        ↶ 撤销
      </button>
      <button class="btn btn-sm" :disabled="!state.canRedo" title="重做（Ctrl/Cmd+Shift+Z）" @click="redo">
        ↷ 重做
      </button>
      <button class="btn btn-sm" :class="{ 'btn-primary': problemCount > 0 }" @click="setProblemDrawerOpen(true)">
        ⚠ 待确认
        <span v-if="problemCount" class="badge-count">{{ problemCount }}</span>
      </button>
      <button class="btn btn-gold btn-sm" @click="onExport" title="把当前稿件导出为浏览器可读的带 ruby 读音 HTML">
        ⭳ 导出读音稿
      </button>
      <button class="icon-btn" title="恢复内置示例数据（清空本地草稿）" @click="onReset">↺</button>
    </div>
  </header>
</template>

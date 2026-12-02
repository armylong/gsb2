<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import {
  flushNow,
  initStore,
  pushToast,
  redo,
  setProblemDrawerOpen,
  state,
  undo,
} from './store'
import TopBar from './components/TopBar.vue'
import DocSidebar from './components/DocSidebar.vue'
import ParagraphCard from './components/ParagraphCard.vue'
import PreviewPane from './components/PreviewPane.vue'
import ProposalPanel from './components/ProposalPanel.vue'
import MarkPopover from './components/MarkPopover.vue'
import OverlapDialog from './components/OverlapDialog.vue'
import ProblemDrawer from './components/ProblemDrawer.vue'
import ToastHost from './components/ToastHost.vue'

initStore()

const activeDoc = computed(() => state.docs.find((d) => d.id === state.ui.activeDocId) ?? state.docs[0])

function isEditableTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el || !el.tagName) return false
  const tag = el.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    // 左栏剧本 textarea 由应用历史接管（文字+位置一起撤销）；读音输入框保留原生撤销
    return !el.hasAttribute('data-editor-textarea')
  }
  return false
}

function onGlobalKeydown(e: KeyboardEvent) {
  const mod = e.metaKey || e.ctrlKey
  const key = e.key.toLowerCase()

  if (mod && key === 'z') {
    if (isEditableTarget(e.target)) return // 读音输入框等保留浏览器原生撤销
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
    return
  }
  if (mod && key === 'y') {
    e.preventDefault()
    redo()
    return
  }
  if (mod && key === 's') {
    e.preventDefault()
    flushNow()
    pushToast('success', '草稿已保存到本地浏览器', 1600)
    return
  }
  if (e.key === 'Escape') {
    if (state.overlapDialog) {
      state.overlapDialog = null
    } else if (state.markDraft) {
      state.markDraft = null
    } else if (state.ui.problemDrawerOpen) {
      setProblemDrawerOpen(false)
    }
  }
}

function onBeforeUnload() {
  flushNow()
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown)
  window.addEventListener('beforeunload', onBeforeUnload)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  window.removeEventListener('beforeunload', onBeforeUnload)
})
</script>

<template>
  <div class="app-shell">
    <TopBar />
    <div class="workspace">
      <DocSidebar />

      <main class="editor-col">
        <div v-if="activeDoc" class="doc-head">
          <div class="doc-head-row">
            <div class="doc-head-main">
              <h1>{{ activeDoc.title }}</h1>
              <p>{{ activeDoc.subtitle }}</p>
            </div>
          </div>
        </div>

        <ParagraphCard v-for="p in activeDoc?.paragraphs ?? []" :key="p.id" :para="p" />

        <div class="editor-foot">
          操作提示：选中文字 → 浮层填读音 → 确认；改原文后标注自动跟字，丢失位置进「待确认」。<br />
          快捷键：Ctrl/⌘+Z 撤销 · Ctrl/⌘+Shift+Z 重做 · Ctrl/⌘+S 立即保存
        </div>
      </main>

      <aside class="rail-col">
        <PreviewPane />
        <ProposalPanel />
      </aside>
    </div>

    <MarkPopover />
    <OverlapDialog />
    <ProblemDrawer />
    <ToastHost />
  </div>
</template>

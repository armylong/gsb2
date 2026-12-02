<script setup lang="ts">
import { computed } from 'vue'
import { openProblemCountForDoc, resetSample, setActiveDoc, state } from '../store'

const docs = computed(() => state.docs)

function onReset() {
  if (window.confirm('将清空当前浏览器里的草稿与全部标注，恢复内置示例稿件。确定继续？')) {
    resetSample()
  }
}
</script>

<template>
  <aside class="doc-side">
    <div class="side-heading">稿件与名单 · {{ docs.length }}</div>
    <div class="doc-list">
      <button
        v-for="doc in docs"
        :key="doc.id"
        class="doc-item"
        :class="{ active: state.ui.activeDocId === doc.id }"
        @click="setActiveDoc(doc.id)"
      >
        <div class="doc-item-title">{{ doc.title }}</div>
        <div class="doc-item-sub">{{ doc.subtitle }}</div>
        <div class="doc-item-meta">
          <span>{{ doc.paragraphs.length }} 段</span>
          <span v-if="openProblemCountForDoc(doc.id) > 0" class="doc-problem-badge">
            ⚠ {{ openProblemCountForDoc(doc.id) }} 处待确认
          </span>
        </div>
      </button>
    </div>

    <div class="side-foot">
      <p>所有文字、标注、同事建议和待确认位置都自动保存在本浏览器（localStorage），下次打开自动找回。</p>
      <button class="btn btn-sm btn-block" @click="onReset">↺ 恢复示例稿件</button>
    </div>
  </aside>
</template>

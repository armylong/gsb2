<script setup lang="ts">
import { computed } from 'vue'
import { useImpositionStore } from '../composables/useImposition'

const store = useImpositionStore()
const { state, result, effectiveCuts, previewResult, canUndo, isAutoSplit } = store

/** 可作为切点的位置：第 1..N-1 页之后 */
const cutOptions = computed(() =>
  Array.from({ length: state.pageCount - 1 }, (_, i) => i + 1),
)

function isActiveCut(p: number) {
  if (state.preview) return state.preview.pendingCuts.includes(p)
  return effectiveCuts.value.includes(p)
}

const pendingChanged = computed(
  () =>
    state.preview !== null &&
    state.preview.pendingCuts.join(',') !== effectiveCuts.value.join(','),
)
</script>

<template>
  <section class="split-panel">
    <header class="split-head">
      <h2>拆册</h2>
      <span class="mode-tag">{{ isAutoSplit ? '自动按张数拆分' : '手工拆分点' }}</span>
      <button
        type="button"
        class="link-btn"
        :disabled="isAutoSplit"
        @click="store.resetToAuto()"
      >
        恢复自动
      </button>
      <button
        type="button"
        class="link-btn"
        :disabled="!canUndo"
        @click="store.undoCuts()"
      >
        ↩ 撤回上一次拆分
      </button>
    </header>

    <p class="hint">
      勾选切点表示「第 N 页之后分册」。调整先进入预览，受影响的纸张会高亮，确认后才真正应用。
    </p>

    <div class="cut-grid">
      <label
        v-for="p in cutOptions"
        :key="p"
        class="cut-chip"
        :class="{ on: isActiveCut(p) }"
      >
        <input
          type="checkbox"
          :checked="isActiveCut(p)"
          @change="store.toggleCutPreview(p)"
        />
        第 {{ p }} 页后
      </label>
    </div>

    <div v-if="state.preview" class="preview-banner">
      <template v-if="pendingChanged">
        <p>
          预览中：将拆成 {{ previewResult?.booklets.length }} 册，
          受影响的是当前第 {{ state.preview.affectedBookNos.join('、') || '—' }} 册（橙色脉冲）。
        </p>
        <div class="banner-actions">
          <button type="button" class="primary" @click="store.applyPreview()">应用拆分点</button>
          <button type="button" class="ghost" @click="store.discardPreview()">放弃</button>
        </div>
      </template>
      <template v-else>
        <p>切点与当前一致，无变化。</p>
        <div class="banner-actions">
          <button type="button" class="ghost" @click="store.discardPreview()">关闭预览</button>
        </div>
      </template>
    </div>

    <div class="book-summary">
      <div v-for="b in result.booklets" :key="b.bookNo" class="book-item">
        <strong>第 {{ b.bookNo }} 册</strong>
        <span>真实页 {{ b.realPages[0] }}–{{ b.realPages[b.realPages.length - 1] }}（{{ b.realPageCount }} 页）</span>
        <span :class="{ warn: b.blankCount > 0 }">补白 {{ b.blankCount }} 页</span>
        <span>{{ b.sheetCount }} 张纸</span>
        <button
          type="button"
          class="mini-print"
          @click="store.requestPrint({ kind: 'booklet', bookNo: b.bookNo })"
        >
          打印整册
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.split-panel {
  border: 1px solid #d0d5dd;
  border-radius: 14px;
  background: #fcfcfd;
  padding: 14px 16px;
}
.split-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.split-head h2 {
  margin: 0;
  font-size: 16px;
}
.mode-tag {
  font-size: 12px;
  background: #eef4ff;
  color: #1d4ed8;
  border-radius: 999px;
  padding: 2px 10px;
}
.link-btn {
  border: none;
  background: none;
  color: #1d4ed8;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  padding: 2px 4px;
}
.link-btn:disabled {
  color: #98a2b3;
  cursor: not-allowed;
}
.hint {
  font-size: 12px;
  color: #667085;
  margin: 8px 0;
}
.cut-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(110px, 1fr));
  gap: 6px;
}
.cut-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  border: 1px solid #e4e7ec;
  border-radius: 8px;
  padding: 6px 8px;
  font-size: 13px;
  cursor: pointer;
  background: #fff;
}
.cut-chip.on {
  border-color: #f79009;
  background: #fffaeb;
}
.preview-banner {
  margin-top: 12px;
  border: 1px solid #f79009;
  background: #fffaeb;
  border-radius: 10px;
  padding: 10px 12px;
}
.preview-banner p {
  margin: 0 0 8px;
  font-size: 13px;
}
.banner-actions {
  display: flex;
  gap: 8px;
}
.primary {
  background: #b54708;
  color: #fff;
  border: none;
  border-radius: 8px;
  padding: 6px 16px;
  cursor: pointer;
  font: inherit;
}
.ghost {
  background: #fff;
  color: #475467;
  border: 1px solid #d0d5dd;
  border-radius: 8px;
  padding: 6px 16px;
  cursor: pointer;
  font: inherit;
}
.book-summary {
  margin-top: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.book-item {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  border: 1px solid #eaecf0;
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 13px;
  background: #fff;
}
.book-item .warn { color: #b54708; font-weight: 700; }
.mini-print {
  margin-left: auto;
  border: 1px solid #4f7cff;
  color: #1d4ed8;
  background: #fff;
  border-radius: 8px;
  padding: 4px 12px;
  cursor: pointer;
  font: inherit;
  font-size: 12px;
}
</style>

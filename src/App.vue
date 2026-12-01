<script setup lang="ts">
import { computed } from 'vue'
import ControlPanel from './components/ControlPanel.vue'
import SheetView from './components/SheetView.vue'
import ReaderPreview from './components/ReaderPreview.vue'
import SplitPanel from './components/SplitPanel.vue'
import PrintRoot from './components/PrintRoot.vue'
import { useImpositionStore } from './composables/useImposition'

const store = useImpositionStore()
const { state, result, previewResult } = store

const previewSheets = computed(() => {
  if (!state.preview || !previewResult.value) return []
  return previewResult.value.booklets.flatMap((b) =>
    b.sheets.map((s) => ({ booklet: b, sheet: s })),
  )
})
</script>

<template>
  <div class="app-shell">
    <header class="app-header no-print">
      <h1>骑马钉小册子 · 拼版校样台</h1>
      <p>
        逻辑页 1–{{ state.pageCount }} ·
        {{ state.direction === 'ltr' ? '左翻阅读' : '右翻阅读' }} ·
        {{ state.flip === 'longEdge' ? '长边翻转' : '短边翻转' }}
      </p>
    </header>

    <div class="layout no-print">
      <ControlPanel class="sidebar" />

      <main class="workspace">
        <SplitPanel class="block" />

        <section v-if="state.preview" class="block preview-zone">
          <h2 class="block-title">
            拆分预览（虚线为「应用后」的纸面，正式结果在下方）
          </h2>
          <div class="sheet-stack">
            <SheetView
              v-for="ps in previewSheets"
              :key="`ghost-${ps.booklet.bookNo}-${ps.sheet.sheetNo}`"
              :booklet="ps.booklet"
              :sheet="ps.sheet"
              :selected-page="state.selectedPage"
              ghost
            />
          </div>
        </section>

        <section class="block">
          <h2 class="block-title">一张纸摊开：正反面与翻面朝向</h2>
          <div
            v-for="booklet in result.booklets"
            :key="booklet.bookNo"
            class="booklet-block"
          >
            <h3 class="booklet-title">
              第 {{ booklet.bookNo }} 册
              <span class="sub">
                真实 {{ booklet.realPageCount }} 页 · 补白 {{ booklet.blankCount }} 页 ·
                {{ booklet.sheetCount }} 张纸（从外到内套帖）
              </span>
            </h3>
            <div class="sheet-stack">
              <SheetView
                v-for="sheet in booklet.sheets"
                :key="`${booklet.bookNo}-${sheet.sheetNo}`"
                :booklet="booklet"
                :sheet="sheet"
                :selected-page="state.selectedPage"
              />
            </div>
          </div>
        </section>

        <section class="block">
          <h2 class="block-title">读者翻页顺序（合上书 → 逐页翻开）</h2>
          <div class="reader-stack">
            <ReaderPreview
              v-for="booklet in result.booklets"
              :key="`reader-${booklet.bookNo}`"
              :booklet="booklet"
              :direction="state.direction"
              :selected-page="state.selectedPage"
            />
          </div>
        </section>
      </main>
    </div>

    <PrintRoot />
  </div>
</template>

<style scoped>
.app-shell {
  max-width: 1440px;
  margin: 0 auto;
  padding: 20px;
}
.app-header h1 {
  margin: 0 0 4px;
  font-size: 22px;
}
.app-header p {
  margin: 0 0 16px;
  color: #667085;
  font-size: 13px;
}
.layout {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}
.sidebar {
  position: sticky;
  top: 16px;
}
.workspace {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}
.block {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.block-title {
  margin: 0;
  font-size: 16px;
}
.preview-zone {
  border: 1px dashed #f79009;
  border-radius: 14px;
  padding: 12px;
  background: #fffaeb;
}
.booklet-block {
  border-left: 4px solid #4f7cff;
  padding-left: 12px;
  margin-bottom: 18px;
}
.booklet-title {
  margin: 0 0 10px;
  font-size: 15px;
}
.booklet-title .sub {
  font-weight: 400;
  font-size: 12px;
  color: #667085;
  margin-left: 8px;
}
.sheet-stack,
.reader-stack {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

@media (max-width: 980px) {
  .layout {
    grid-template-columns: 1fr;
  }
  .sidebar {
    position: static;
  }
}
</style>

<script setup lang="ts">
/**
 * 应用外壳：
 * 顶栏（品牌 + 两条例文切换 + 打印看稿入口）
 * 左栏 ControlPanel（原稿 / 设置 / 检查）
 * 右栏 SheetStage（当前帖预览）
 * 弹窗：ViolationInspector / PrintProof
 * 隐藏的 #print-root：打印时唯一输出，使用 print 尺寸的同一套 SheetPage
 */
import ControlPanel from './components/ControlPanel.vue'
import SheetStage from './components/SheetStage.vue'
import ViolationInspector from './components/ViolationInspector.vue'
import PrintProof from './components/PrintProof.vue'
import SheetPage from './components/SheetPage.vue'
import { EXAMPLES } from './lib/examples'
import { layout, loadExample, openPrint, state } from './store'
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand__seal">抄</span>
        <div>
          <div class="brand__title">竖排抄帖底稿</div>
          <div class="brand__sub">横排输入 · 右起竖排 · 格子照写</div>
        </div>
      </div>

      <div class="example-switch" role="group" aria-label="选择短例文">
        <button
          v-for="ex in EXAMPLES"
          :key="ex.id"
          type="button"
          class="example-btn"
          :class="{ 'is-active': state.exampleId === ex.id }"
          :title="ex.desc"
          @click="loadExample(ex)"
        >
          {{ ex.title }}
          <span v-if="ex.badge" class="example-badge">{{ ex.badge }}</span>
        </button>
      </div>

      <div class="topbar__actions">
        <button type="button" class="btn btn--print" :disabled="layout.pages.length === 0" @click="openPrint">
          🖨 打印看稿
        </button>
      </div>
    </header>

    <div class="workspace">
      <ControlPanel />
      <SheetStage />
    </div>

    <ViolationInspector v-if="state.inspectKey" />
    <PrintProof v-if="state.printOpen" />
  </div>

  <!-- 打印专用输出：屏幕隐藏，@media print 时只显示这一块 -->
  <div class="print-root" aria-hidden="true">
    <div v-for="page in layout.pages" :key="`print-page-${page.index}`" class="print-page-break">
      <SheetPage
        :page="page"
        cell-size="print"
        :total-pages="layout.pages.length"
        :cols-per-sheet="state.settings.colsPerSheet"
        :ink-light="state.inkLight"
      />
    </div>
  </div>
</template>

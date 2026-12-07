<script setup lang="ts">
import { computed, onMounted } from 'vue'
import SheetGrid from './components/SheetGrid.vue'
import FormulaBar from './components/FormulaBar.vue'
import FillPreview from './components/FillPreview.vue'
import ModeReview from './components/ModeReview.vue'
import CyclePanel from './components/CyclePanel.vue'
import ExportPanel from './components/ExportPanel.vue'
import { useWorkbook } from './state/workbook'
import { SAMPLE_HINT } from './engine/sample'

const wb = useWorkbook()

const undoLabel = computed(() => wb.undoLabel.value)
const redoLabel = computed(() => wb.redoLabel.value)

onMounted(() => {
  wb.loadSample()
})
</script>

<template>
  <div class="app">
    <header class="app-head">
      <div class="title-block">
        <h1>公式引用演练纸</h1>
        <p class="tagline">
          看清「谁跟着谁改」：写公式、拖填充、锁行列。{{ SAMPLE_HINT }}
        </p>
      </div>
      <div class="head-actions">
        <button class="ghost small" @click="wb.loadSample()">载入样例</button>
        <button class="ghost small" @click="wb.clearAll()">清空</button>
        <button
          class="ghost small"
          :disabled="!wb.canUndo.value"
          :title="undoLabel ? `撤销：${undoLabel}` : '没有可撤销的操作'"
          @click="wb.undo()"
        >
          ↶ 撤销{{ undoLabel ? `「${undoLabel}」` : '' }}
        </button>
        <button
          class="ghost small"
          :disabled="!wb.canRedo.value"
          :title="redoLabel ? `重做：${redoLabel}` : '没有可重做的操作'"
          @click="wb.redo()"
        >
          ↷ 重做
        </button>
        <label class="check small-check">
          <input v-model="wb.showFormulas.value" type="checkbox" />
          显示公式
        </label>
      </div>
    </header>

    <div v-if="wb.notice.value" class="notice" :class="wb.notice.value.tone" @click="wb.clearNotice()">
      {{ wb.notice.value.text }}
    </div>

    <main class="layout">
      <section class="left">
        <FormulaBar :wb="wb" />
        <div class="key-help">
          <span><kbd>↑↓←→</kbd> 选格</span>
          <span><kbd>Shift</kbd>+方向 扩选</span>
          <span><kbd>Enter</kbd> 试填</span>
          <span><kbd>Enter</kbd> 应用 / <kbd>Esc</kbd> 取消</span>
          <span><kbd>⌘Z</kbd> 撤销整次填充</span>
          <span><kbd>Delete</kbd> 清格</span>
        </div>
        <SheetGrid :wb="wb" />
        <FillPreview :wb="wb" />
      </section>
      <aside class="right">
        <ModeReview :wb="wb" />
        <CyclePanel :wb="wb" />
        <ExportPanel :wb="wb" />
        <section class="panel help-panel">
          <h2>怎么练</h2>
          <ol>
            <li>先选中一格写数字，再写一条 =A1+B1 这样的公式。</li>
            <li>选中公式格，拖动右下角小方块向右或向下拉；松开前表格会预告每个目标公式。</li>
            <li>在「固定方式复核」里把 A1 改成 $A$1，再拖同一段，看看目标公式和结果如何变化。</li>
            <li>故意让两格互指，环面板会列出绕圈路径；改掉一格后计算恢复。</li>
            <li>按 ⌘/Ctrl+Z，整次填充连同被覆盖的原数值一起回来。</li>
            <li>最后用「核对单」导出一次试填前后对照。</li>
          </ol>
        </section>
      </aside>
    </main>
  </div>
</template>

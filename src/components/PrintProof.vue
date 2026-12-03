<script setup lang="ts">
/**
 * 打印看稿：
 * - 屏幕上以 A4 观感逐帖列出，格子 / 内容 / 留白全部来自同一个 layout，与主预览一致
 * - 「打印 / 另存 PDF」调 window.print()；打印样式只输出 #print-root 里的 SheetPage
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import SheetPage from './SheetPage.vue'
import { closePrint, layout, state } from '../store'

const scrollRef = ref<HTMLElement | null>(null)
const proofCell = ref(38)
let ro: ResizeObserver | null = null

const pageCount = computed(() => layout.value.pages.length)

function updateSize() {
  const el = scrollRef.value
  if (!el) return
  const C = state.settings.colsPerSheet
  const availW = el.clientWidth - 64
  const byW = (availW - (C - 1) * 12) / C
  proofCell.value = Math.max(24, Math.floor(Math.min(46, byW)))
}

function doPrint() {
  // 确保打印根节点（始终以 print 尺寸渲染）已随最新 layout 更新
  nextTick(() => window.print())
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') closePrint()
}

onMounted(() => {
  updateSize()
  if (scrollRef.value && 'ResizeObserver' in window) {
    ro = new ResizeObserver(updateSize)
    ro.observe(scrollRef.value)
  }
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  ro?.disconnect()
  window.removeEventListener('keydown', onKeydown)
})

watch(
  () => state.printOpen,
  async (open) => {
    if (open) {
      await nextTick()
      updateSize()
    }
  },
)
</script>

<template>
  <div class="modal-overlay proof-overlay" @click.self="closePrint">
    <div class="modal proof-modal" role="dialog" aria-modal="true" aria-label="打印看稿">
      <div class="modal__header proof-toolbar">
        <h3>打印看稿</h3>
        <span class="proof-toolbar__info">
          共 {{ pageCount }} 帖 · 每列 {{ state.settings.rowsPerCol }} 格 · 每帖
          {{ state.settings.colsPerSheet }} 列 · 留白与圈注前的预览完全一致
        </span>
        <button type="button" class="modal__close" aria-label="关闭" @click="closePrint">✕</button>
      </div>
      <div ref="scrollRef" class="proof-scroll">
        <div v-for="page in layout.pages" :key="page.index" class="proof-page">
          <SheetPage
            :page="page"
            :cell-size="proofCell"
            :total-pages="layout.pages.length"
            :cols-per-sheet="state.settings.colsPerSheet"
            :ink-light="state.inkLight"
          />
        </div>
      </div>
      <div class="modal__footer">
        <button type="button" class="btn" @click="closePrint">返回编辑</button>
        <button type="button" class="btn btn--print" :disabled="pageCount === 0" @click="doPrint">
          🖨 打印 / 另存为 PDF
        </button>
      </div>
    </div>
  </div>
</template>

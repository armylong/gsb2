<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useImpositionStore } from '../composables/useImposition'

const store = useImpositionStore()
const { state, result, printItems } = store

const pages = computed(() =>
  printItems.value.map((item) => {
    const booklet = result.value.booklets.find((b) => b.bookNo === item.bookNo)!
    const sheet = booklet.sheets.find((s) => s.sheetNo === item.sheetNo)!
    const side = sheet[item.side]
    return { item, booklet, sheet, side }
  }),
)

function cellClass(up: boolean, blank: boolean) {
  return ['p-cell', { upside: !up, blank }]
}

function startPrint() {
  // 等 DOM 把打印根渲染出来再唤起打印对话框
  requestAnimationFrame(() => {
    window.print()
  })
}

function onAfterPrint() {
  store.clearPrint()
}

watch(
  () => state.printScope,
  (scope) => {
    if (scope) startPrint()
  },
)

onMounted(() => window.addEventListener('afterprint', onAfterPrint))
onUnmounted(() => window.removeEventListener('afterprint', onAfterPrint))
</script>

<template>
  <Teleport to="body">
    <div v-if="state.printScope" class="print-root" aria-hidden="false">
      <div v-for="(p, idx) in pages" :key="`${p.item.bookNo}-${p.item.sheetNo}-${p.item.side}`" class="p-page">
        <div class="p-head">
          第 {{ p.item.bookNo }} 册 · 第 {{ p.item.sheetNo }} 张 ·
          {{ p.item.side === 'front' ? '正面' : '背面' }}
          （打印顺序 {{ idx + 1 }}/{{ pages.length }}）
        </div>
        <div class="p-sheet" :class="{ back: p.item.side === 'back' }">
          <div :class="cellClass(p.side.left.up, p.side.left.slotInfo.blank)">
            <span class="p-orient">{{ p.side.left.orientationArrow }} {{ p.side.left.up ? '正立' : '倒置' }}</span>
            <span class="p-num">
              {{ p.side.left.slotInfo.blank ? '空白' : p.side.left.slotInfo.logicalPage }}
            </span>
            <span class="p-spine">{{ p.side.left.spineArrow }} 中缝</span>
          </div>
          <div class="p-fold">中缝折线</div>
          <div :class="cellClass(p.side.right.up, p.side.right.slotInfo.blank)">
            <span class="p-orient">{{ p.side.right.orientationArrow }} {{ p.side.right.up ? '正立' : '倒置' }}</span>
            <span class="p-num">
              {{ p.side.right.slotInfo.blank ? '空白' : p.side.right.slotInfo.logicalPage }}
            </span>
            <span class="p-spine">{{ p.side.right.spineArrow }} 中缝</span>
          </div>
        </div>
        <div class="p-flip-hint">{{ p.side.flipHint }}</div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.print-root {
  display: none;
}

@media print {
  .print-root {
    display: block;
  }
  .p-page {
    page-break-after: always;
    break-after: page;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 95vh;
  }
  .p-page:last-child {
    page-break-after: auto;
    break-after: auto;
  }
  .p-head {
    font-size: 12pt;
    margin-bottom: 8pt;
  }
  .p-sheet {
    display: grid;
    grid-template-columns: 1fr 8pt 1fr;
    width: 90vw;
    height: 60vh;
    border: 1.5pt solid #000;
  }
  .p-cell {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-around;
    border: 1pt solid #000;
  }
  .p-cell.blank {
    background: repeating-linear-gradient(
      45deg,
      #f2f2f2,
      #f2f2f2 8pt,
      #e0e0e0 8pt,
      #e0e0e0 16pt
    );
  }
  .p-cell.upside .p-num {
    transform: rotate(180deg);
  }
  .p-num {
    font-size: 64pt;
    font-weight: 800;
  }
  .p-orient,
  .p-spine {
    font-size: 12pt;
  }
  .p-fold {
    display: flex;
    align-items: center;
    justify-content: center;
    writing-mode: vertical-rl;
    font-size: 9pt;
    border-left: 1pt dashed #555;
    border-right: 1pt dashed #555;
  }
  .p-flip-hint {
    font-size: 10pt;
    margin-top: 8pt;
  }
}
</style>

<script setup lang="ts">
import { computed } from 'vue'
import {
  SIDE_LABEL,
  type Booklet,
  type ImposedCell,
  type Sheet,
} from '../imposition/engine'
import CellCard from './CellCard.vue'
import { useImpositionStore } from '../composables/useImposition'

const props = defineProps<{
  booklet: Booklet
  sheet: Sheet
  selectedPage: number | null
  ghost?: boolean
}>()

const store = useImpositionStore()

const layerText = computed(() => {
  if (props.sheet.sheetNo === 1) return '最外层（封面套在外面）'
  if (props.sheet.sheetNo === props.sheet.totalSheets) return '最内层'
  return `第 ${props.sheet.sheetNo} 层`
})

const pulsing = computed(() =>
  props.ghost ? false : store.isPulsing(props.booklet.bookNo, props.sheet.sheetNo),
)

function isSelected(cell: ImposedCell) {
  return cell.slotInfo.logicalPage !== null && cell.slotInfo.logicalPage === props.selectedPage
}

function onSelect(cell: ImposedCell) {
  const p = cell.slotInfo.logicalPage
  if (p !== null) store.selectPage(p)
}
</script>

<template>
  <section class="sheet" :class="{ pulse: pulsing, ghost }">
    <header class="sheet-head">
      <div>
        <strong>第 {{ booklet.bookNo }} 册 · 第 {{ sheet.sheetNo }} / {{ sheet.totalSheets }} 张纸</strong>
        <span class="layer">{{ layerText }}</span>
      </div>
      <button
        v-if="!ghost"
        type="button"
        class="mini-btn"
        @click="store.requestPrint({ kind: 'sheet', bookNo: booklet.bookNo, sheetNo: sheet.sheetNo })"
      >
        打印这张
      </button>
    </header>

    <div class="sides">
      <div v-for="side in [sheet.front, sheet.back]" :key="side.side" class="side">
        <div class="side-head">
          <span class="side-name">{{ SIDE_LABEL[side.side] }}</span>
          <span class="top-mark" :class="{ down: side.topArrow === '↓' }">
            纸面顶部 {{ side.topArrow }}
          </span>
        </div>
        <div class="side-grid">
          <CellCard
            :cell="side.left"
            :selected="isSelected(side.left)"
            @select="onSelect"
          />
          <div class="fold">
            <span class="fold-line"></span>
            <span class="fold-label">中缝折线</span>
            <span class="fold-line"></span>
          </div>
          <CellCard
            :cell="side.right"
            :selected="isSelected(side.right)"
            @select="onSelect"
          />
        </div>
        <p class="flip-hint">{{ side.flipHint }}</p>
      </div>

      <div class="flip-arrow" aria-hidden="true">
        <span class="arrow-circle">⇄</span>
        <span class="arrow-text">翻面</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.sheet {
  border: 1px solid #d0d5dd;
  border-radius: 14px;
  background: #fcfcfd;
  padding: 14px 16px;
}
.sheet.pulse {
  animation: pulse 1.1s ease-in-out 2;
  border-color: #f79009;
}
.sheet.ghost {
  opacity: 0.72;
  border-style: dashed;
  background: #fafafa;
}
@keyframes pulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(247, 144, 9, 0); }
  50% { box-shadow: 0 0 0 6px rgba(247, 144, 9, 0.28); }
}
.sheet-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
  gap: 8px;
  flex-wrap: wrap;
}
.layer {
  margin-left: 10px;
  font-size: 12px;
  color: #667085;
}
.mini-btn {
  border: 1px solid #4f7cff;
  color: #1d4ed8;
  background: #fff;
  border-radius: 8px;
  padding: 4px 12px;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
}
.mini-btn:hover { background: #eef4ff; }
.sides {
  display: flex;
  gap: 18px;
  align-items: stretch;
  flex-wrap: wrap;
}
.side {
  flex: 1 1 360px;
  min-width: 320px;
  border: 1px solid #e4e7ec;
  border-radius: 10px;
  padding: 10px;
  background: #fff;
}
.side-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}
.side-name {
  font-weight: 700;
}
.top-mark {
  font-size: 12px;
  color: #15613b;
  background: #e7f6ec;
  padding: 2px 8px;
  border-radius: 999px;
}
.top-mark.down {
  color: #b42318;
  background: #fee4e2;
}
.side-grid {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  gap: 6px;
  align-items: center;
}
.fold {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  align-self: stretch;
  justify-content: center;
}
.fold-line {
  width: 0;
  border-left: 2px dashed #98a2b3;
  flex: 1;
}
.fold-label {
  writing-mode: vertical-rl;
  font-size: 11px;
  color: #667085;
  letter-spacing: 2px;
}
.flip-hint {
  margin: 8px 0 0;
  font-size: 12px;
  color: #667085;
}
.flip-arrow {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  color: #4f7cff;
}
.arrow-circle {
  font-size: 26px;
  border: 2px solid #4f7cff;
  border-radius: 50%;
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.arrow-text {
  font-size: 12px;
}
</style>

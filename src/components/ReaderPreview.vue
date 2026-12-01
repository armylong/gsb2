<script setup lang="ts">
import { computed } from 'vue'
import {
  readerSpreads,
  SLOT_ROLE_LABEL,
  type Booklet,
  type PaddedSlot,
  type ReadingDirection,
} from '../imposition/engine'
import { useImpositionStore } from '../composables/useImposition'

const props = defineProps<{
  booklet: Booklet
  direction: ReadingDirection
  selectedPage: number | null
}>()

const store = useImpositionStore()
const spreads = computed(() => readerSpreads(props.booklet, props.direction))

/** 左格放哪个槽位 */
function leftSlot(s: (typeof spreads.value)[number]): PaddedSlot | null {
  return props.direction === 'ltr' ? s.near : s.far
}
function rightSlot(s: (typeof spreads.value)[number]): PaddedSlot | null {
  return props.direction === 'ltr' ? s.far : s.near
}

function pick(slot: PaddedSlot | null) {
  if (slot === null) return { cls: 'empty', title: '纸面外（无页面）', num: '—', role: '' }
  if (slot.blank) {
    return { cls: 'blank', title: slot.blankNote ?? '补白页', num: '空白', role: slot.blankNote ?? '补白' }
  }
  return {
    cls: 'real',
    title: `逻辑第 ${slot.logicalPage} 页`,
    num: String(slot.logicalPage),
    role: SLOT_ROLE_LABEL[slot.role],
  }
}

function clickPage(slot: PaddedSlot | null) {
  if (slot && !slot.blank) store.selectPage(slot.logicalPage!)
}
</script>

<template>
  <section class="reader">
    <header class="reader-head">
      <strong>读者翻页预览 · 第 {{ booklet.bookNo }} 册</strong>
      <span class="turn-hint">
        <template v-if="direction === 'ltr'">左翻阅读：书页从右向左翻 → 翻页箭头 ←</template>
        <template v-else>右翻阅读：书页从左向右翻 → 翻页箭头 →</template>
      </span>
    </header>

    <ol class="spread-list">
      <li v-for="sp in spreads" :key="sp.index" class="spread-row">
        <span class="spread-no">跨页 {{ sp.index }}</span>
        <div class="open-book" :class="direction">
          <button
            type="button"
            class="page-box"
            :class="[pick(leftSlot(sp)).cls, { active: leftSlot(sp)?.logicalPage === selectedPage }]"
            :title="pick(leftSlot(sp)).title"
            @click="clickPage(leftSlot(sp))"
          >
            <span class="page-num">{{ pick(leftSlot(sp)).num }}</span>
            <span class="page-role">{{ pick(leftSlot(sp)).role }}</span>
          </button>
          <div class="book-spine">书脊</div>
          <button
            type="button"
            class="page-box"
            :class="[pick(rightSlot(sp)).cls, { active: rightSlot(sp)?.logicalPage === selectedPage }]"
            :title="pick(rightSlot(sp)).title"
            @click="clickPage(rightSlot(sp))"
          >
            <span class="page-num">{{ pick(rightSlot(sp)).num }}</span>
            <span class="page-role">{{ pick(rightSlot(sp)).role }}</span>
          </button>
        </div>
        <span class="spread-label">{{ sp.label }}</span>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.reader {
  border: 1px solid #d0d5dd;
  border-radius: 14px;
  background: #fcfcfd;
  padding: 14px 16px;
}
.reader-head {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.turn-hint {
  font-size: 12px;
  color: #4f7cff;
  background: #eef4ff;
  padding: 3px 10px;
  border-radius: 999px;
}
.spread-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.spread-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.spread-no {
  width: 64px;
  font-size: 12px;
  color: #667085;
}
.open-book {
  display: grid;
  grid-template-columns: 120px 14px 120px;
  gap: 0;
}
.page-box {
  height: 92px;
  border: 2px solid #2f3b52;
  background: #fff;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: pointer;
  font: inherit;
  color: #1d2735;
  padding: 4px;
}
.open-book.ltr .page-box:first-child { border-radius: 8px 0 0 8px; }
.open-book.ltr .page-box:last-child { border-radius: 0 8px 8px 0; }
.open-book.rtl .page-box:first-child { border-radius: 0 8px 8px 0; }
.open-book.rtl .page-box:last-child { border-radius: 8px 0 0 8px; }
.page-box.blank {
  background: repeating-linear-gradient(45deg, #f4f6fa, #f4f6fa 6px, #e6eaf2 6px, #e6eaf2 12px);
  border-style: dashed;
  color: #667085;
}
.page-box.empty {
  background: #f2f4f7;
  border-color: #e4e7ec;
  color: #98a2b3;
  cursor: default;
}
.page-box.active {
  border-color: #d9480f;
  box-shadow: 0 0 0 3px rgba(217, 72, 15, 0.25);
}
.page-num {
  font-size: 26px;
  font-weight: 800;
}
.page-role {
  font-size: 11px;
  color: #475467;
}
.book-spine {
  background: #344054;
  color: #fff;
  font-size: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  writing-mode: vertical-rl;
  letter-spacing: 2px;
}
.spread-label {
  font-size: 12px;
  color: #475467;
}
</style>

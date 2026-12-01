<script setup lang="ts">
import { computed } from 'vue'
import { SIDE_LABEL, SLOT_LABEL } from '../imposition/engine'
import { useImpositionStore } from '../composables/useImposition'

const store = useImpositionStore()
const { state, result, selectedLocation } = store

const pages = computed(() =>
  Array.from({ length: state.pageCount }, (_, i) => i + 1),
)

const locText = computed(() => {
  const loc = selectedLocation.value
  if (!loc) return '—'
  return `第 ${loc.bookNo} 册 · 第 ${loc.sheetNo} 张纸 · ${SIDE_LABEL[loc.sideName]} · ${SLOT_LABEL[loc.cell.slot]}`
})

/** 样册一键回到完整默认场景：页数恢复、单册张数放宽到不拆册 */
function loadPreset(pageCount: number) {
  store.setPageCount(pageCount)
  store.setMaxSheets(24)
}
</script>

<template>
  <aside class="panel">
    <h2>校样设置</h2>

    <div class="preset-row">
      <button type="button" class="preset" @click="loadPreset(8)">载入 8 页样册</button>
      <button type="button" class="preset" @click="loadPreset(10)">载入 10 页（补白）</button>
    </div>

    <label class="field">
      <span>逻辑页总数（编号 1–N）</span>
      <input
        type="number"
        min="1"
        max="96"
        :value="state.pageCount"
        @input="store.setPageCount(Number(($event.target as HTMLInputElement).value))"
      />
    </label>

    <fieldset class="field">
      <legend>阅读 / 翻纸方向</legend>
      <div class="seg">
        <button
          type="button"
          :class="{ on: state.direction === 'ltr' }"
          @click="store.setDirection('ltr')"
        >
          左翻（书脊在左）
        </button>
        <button
          type="button"
          :class="{ on: state.direction === 'rtl' }"
          @click="store.setDirection('rtl')"
        >
          右翻（书脊在右）
        </button>
      </div>
    </fieldset>

    <fieldset class="field">
      <legend>补白位置（共 {{ result.totalBlankPages }} 张空白）</legend>
      <label class="radio">
        <input
          type="radio"
          :checked="state.blankMode === 'tail'"
          @change="store.setBlankMode('tail')"
        />
        全部放在尾部（封底之后）
      </label>
      <label class="radio">
        <input
          type="radio"
          :checked="state.blankMode === 'beforeBack'"
          @change="store.setBlankMode('beforeBack')"
        />
        放在封底前（封底固定在最后）
      </label>
    </fieldset>

    <fieldset class="field">
      <legend>双面打印翻面方式</legend>
      <label class="radio">
        <input
          type="radio"
          :checked="state.flip === 'longEdge'"
          @change="store.setFlip('longEdge')"
        />
        长边翻转（背面整面倒置 ↓）
      </label>
      <label class="radio">
        <input
          type="radio"
          :checked="state.flip === 'shortEdge'"
          @change="store.setFlip('shortEdge')"
        />
        短边翻转（背面保持正立 ↑）
      </label>
    </fieldset>

    <label class="field">
      <span>单册最大张数（每张 4 页）</span>
      <input
        type="number"
        min="1"
        max="24"
        :value="state.maxSheets"
        @input="store.setMaxSheets(Number(($event.target as HTMLInputElement).value))"
      />
    </label>

    <div class="field">
      <span class="field-title">页号定位（点任意一页反查纸面）</span>
      <div class="page-grid">
        <button
          v-for="p in pages"
          :key="p"
          type="button"
          class="page-chip"
          :class="{ on: state.selectedPage === p }"
          @click="store.selectPage(p)"
        >
          {{ p }}
        </button>
      </div>
    </div>

    <div class="loc-card" v-if="selectedLocation">
      <h3>第 {{ state.selectedPage }} 页在哪？</h3>
      <p class="loc-main">{{ locText }}</p>
      <p class="loc-detail">
        朝向箭头 {{ selectedLocation.cell.orientationArrow }}（{{ selectedLocation.cell.up ? '正立' : '倒置' }}），
        靠中缝方向 {{ selectedLocation.cell.spineArrow }}
        （{{ selectedLocation.cell.slot === 'left' ? '右边缘贴中缝' : '左边缘贴中缝' }}）
      </p>
    </div>

    <div class="stats">
      共 {{ result.booklets.length }} 册 · {{ result.totalSheets }} 张纸 ·
      真实页 {{ result.totalRealPages }} · 补白 {{ result.totalBlankPages }}
    </div>
  </aside>
</template>

<style scoped>
.panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  background: #101828;
  color: #e4e7ec;
  padding: 18px 16px;
  border-radius: 14px;
}
.panel h2 {
  margin: 0;
  font-size: 17px;
}
.preset-row {
  display: flex;
  gap: 8px;
}
.preset {
  flex: 1;
  border: 1px solid #4f7cff;
  background: transparent;
  color: #c7d7fe;
  border-radius: 8px;
  padding: 6px 4px;
  cursor: pointer;
  font: inherit;
  font-size: 12px;
}
.preset:hover { background: rgba(79, 124, 255, 0.18); }
.field {
  border: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.field > span,
.field legend,
.field-title {
  font-size: 13px;
  font-weight: 600;
  color: #cbd5e1;
}
.field input[type='number'] {
  width: 100%;
  box-sizing: border-box;
  border-radius: 8px;
  border: 1px solid #344054;
  background: #1d2939;
  color: #fff;
  padding: 8px 10px;
  font: inherit;
}
.seg {
  display: flex;
  gap: 6px;
}
.seg button {
  flex: 1;
  border: 1px solid #344054;
  background: #1d2939;
  color: #cbd5e1;
  border-radius: 8px;
  padding: 8px 6px;
  cursor: pointer;
  font: inherit;
  font-size: 12px;
}
.seg button.on {
  border-color: #4f7cff;
  background: #1e3a8a;
  color: #fff;
}
.radio {
  display: flex;
  gap: 8px;
  align-items: center;
  font-size: 13px;
  color: #d0d5dd;
}
.page-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 5px;
}
.page-chip {
  border: 1px solid #344054;
  background: #1d2939;
  color: #e4e7ec;
  border-radius: 6px;
  padding: 6px 0;
  cursor: pointer;
  font: inherit;
}
.page-chip.on {
  border-color: #f79009;
  background: #b54708;
  color: #fff;
}
.loc-card {
  border: 1px solid #f79009;
  border-radius: 10px;
  padding: 10px 12px;
  background: rgba(247, 144, 9, 0.1);
}
.loc-card h3 {
  margin: 0 0 6px;
  font-size: 13px;
  color: #fdb022;
}
.loc-main {
  margin: 0 0 6px;
  font-weight: 700;
  font-size: 14px;
}
.loc-detail {
  margin: 0;
  font-size: 12px;
  color: #cbd5e1;
  line-height: 1.6;
}
.stats {
  font-size: 12px;
  color: #98a2b3;
  border-top: 1px solid #344054;
  padding-top: 10px;
}
</style>

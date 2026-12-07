<script setup lang="ts">
import { ref } from 'vue'
import { LEGEND_ITEMS, LEGEND_SIZES } from '../data/course'
import LegendMark from './LegendMark.vue'

/** 图例核对矩阵：12 个图例 × 4 档字号 × 明/暗两块底板。 */

const CHECK_ITEMS = [
  '12px 最小档下，对勾 / 横杠 / 感叹号 / 焦点外环仍可分辨',
  '深色底板上图形与短文字边界清楚，没有只剩颜色的图例',
  '关闭图标填充后：实心图形退化为轮廓，含义仍由轮廓 + 行名承担',
  '边框套用系统颜色后：框线随系统文字色，控件轮廓仍连续可辨',
  '状态同色预设下：图形图例与文字图例仍能区分各状态',
  '短文字图例（开/关/已选/不可用/焦点/警告）字面信息完整',
]

const STORAGE_KEY = 'hc-legend-checklist-v1'
const checks = ref<boolean[]>([])
try {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
  checks.value = Array.isArray(saved) && saved.length === CHECK_ITEMS.length ? saved : CHECK_ITEMS.map(() => false)
} catch {
  checks.value = CHECK_ITEMS.map(() => false)
}

function toggleCheck(i: number) {
  checks.value[i] = !checks.value[i]
  localStorage.setItem(STORAGE_KEY, JSON.stringify(checks.value))
}

const doneCount = () => checks.value.filter(Boolean).length
</script>

<template>
  <section class="example-card legend-card" data-example="legend" aria-labelledby="ex-legend-title">
    <header class="example-head">
      <span class="example-index" aria-hidden="true">05</span>
      <div>
        <h2 id="ex-legend-title">图例核对矩阵（图形 + 短文字 · 多字号 · 明暗底）</h2>
        <p>
          每一行是一个图例，四列分别以 12 / 14 / 18 / 24px 渲染；两块底板模拟课程页的浅色卡片与深色区块。
          顶部三个演练开关会实时改变填充、边框与状态色，可直接在矩阵上复核。
        </p>
      </div>
    </header>

    <div class="legend-boards">
      <div v-for="board in (['light', 'dark'] as const)" :key="board" class="legend-board" :data-bg="board">
        <div class="legend-board-head">
          <span class="legend-board-name">{{ board === 'light' ? '浅色底板' : '深色底板' }}</span>
          <span class="legend-board-meta">
            {{ board === 'light' ? '#FFFFFF 底 · 深色图形令牌' : '#0E131C 底 · 提亮图形令牌' }}
          </span>
        </div>

        <div class="legend-matrix" role="table" :aria-label="board === 'light' ? '浅色底板图例矩阵' : '深色底板图例矩阵'">
          <div class="legend-matrix-row legend-matrix-head" role="row">
            <span class="legend-row-name" role="columnheader">图例</span>
            <span v-for="size in LEGEND_SIZES" :key="size.px" class="legend-size-col" role="columnheader">
              {{ size.label }}
            </span>
          </div>
          <div v-for="item in LEGEND_ITEMS" :key="`${board}-${item.id}`" class="legend-matrix-row" role="row">
            <span class="legend-row-name" role="cell">
              <span class="legend-item-name">{{ item.name }}</span>
              <span class="legend-item-kind">{{ item.kind }}</span>
            </span>
            <span
              v-for="size in LEGEND_SIZES"
              :key="size.px"
              class="legend-cell"
              role="cell"
              :style="{ '--legend-size': `${size.px}px` }"
            >
              <LegendMark :item="item" :board="board" />
            </span>
          </div>
        </div>
      </div>
    </div>

    <div class="legend-checklist">
      <div class="legend-checklist-head">
        <h3>本机核对清单</h3>
        <span class="legend-check-progress">{{ doneCount() }} / {{ CHECK_ITEMS.length }} 已核对（保存在此浏览器）</span>
      </div>
      <ul class="legend-check-list">
        <li v-for="(text, i) in CHECK_ITEMS" :key="i">
          <label class="legend-check-label">
            <input type="checkbox" :checked="checks[i]" @change="toggleCheck(i)" />
            <span class="legend-check-box" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round">
                <path d="M20 6 9 17l-5-5" />
              </svg>
            </span>
            <span>{{ text }}</span>
          </label>
        </li>
      </ul>
    </div>
  </section>
</template>

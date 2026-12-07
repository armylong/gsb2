<script setup lang="ts">
import { computed } from 'vue'
import { acceptance, toggleMarker } from '../../state/acceptance'
import { MARKERS } from '../../data/course'
import MarkerChip from './MarkerChip.vue'

/** 示例 02：带选中的标记组（原生 checkbox 芯片，支持多选与禁用探针）。 */
const selectedNames = computed(() =>
  MARKERS.filter((m) => acceptance.markers[m.id]).map((m) => m.label),
)
const selectedCount = computed(() => selectedNames.value.length)
</script>

<template>
  <section class="example-card" data-example="markers" aria-labelledby="ex-markers-title">
    <header class="example-head">
      <span class="example-index" aria-hidden="true">02</span>
      <div>
        <h2 id="ex-markers-title">标记组（带选中）</h2>
        <p>
          课程标签可多选。选中项有实心图形 + 对勾 + 汇总文字；最后一颗“核心必修”是
          <strong>禁用且选中</strong>的组合探针。所有芯片都是原生 checkbox，键盘可操作。
        </p>
      </div>
    </header>

    <fieldset class="marker-fieldset">
      <legend class="fieldset-legend">课程标签（可多选）</legend>
      <div class="marker-grid">
        <MarkerChip
          v-for="m in MARKERS"
          :key="m.id"
          :def="m"
          :checked="!!acceptance.markers[m.id]"
          @toggle="toggleMarker"
        />
      </div>
    </fieldset>

    <p class="selection-summary" aria-live="polite">
      <span class="selection-count">已选 {{ selectedCount }} 项</span>
      <span class="selection-names">{{ selectedNames.length ? selectedNames.join('、') : '（暂无选中）' }}</span>
    </p>

    <p class="example-footnote">
      键盘：Tab 在芯片间移动（焦点环落在整颗芯片外圈），Space 勾选/取消；禁用芯片不参与焦点遍历。
    </p>
  </section>
</template>

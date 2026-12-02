<script setup lang="ts">
import { NESTED_BLOCKS } from '../../data/draft'
import TextBlock from '../TextBlock.vue'

const outerBlocks = NESTED_BLOCKS.filter((b) => b.id.startsWith('na-outer'))
const innerBlocks = NESTED_BLOCKS.filter((b) => b.id.startsWith('na-inner'))
</script>

<template>
  <section id="sample-nested" class="sample-card sample-nested" aria-labelledby="sample-nested-title">
    <header class="sample-head">
      <div class="sample-heading">
        <span class="sample-tag tag-a">样例 A</span>
        <h3 id="sample-nested-title">很窄的两层滚动</h3>
      </div>
      <p class="sample-desc">
        外层是约 240px 宽、自己会滚动的窄栏；里面套一个更矮的独立滚动框。
        工具条的遮挡边界取「内层框 ∩ 外层窄栏 ∩ 视口」的交集。
      </p>
    </header>

    <div class="nested-outer" data-boundary data-scroll tabindex="0" aria-label="样例A 外层滚动窄栏">
      <TextBlock v-for="b in outerBlocks.filter((x) => x.id === 'na-outer-1' || x.id === 'na-outer-2')" :key="b.id" :block="b" />

      <div class="nested-inner" data-boundary data-scroll tabindex="0" aria-label="样例A 内层滚动框">
        <TextBlock v-for="b in innerBlocks" :key="b.id" :block="b" />
      </div>

      <TextBlock v-for="b in outerBlocks.filter((x) => x.id === 'na-outer-3')" :key="b.id" :block="b" />
    </div>

    <p class="sample-tip">
      试法：在内层框里选中靠近顶部的一行 → 工具条翻到下方；选中长代码行或把选区拉长 →
      工具条比框宽时水平退回视口、垂直空间不足时进入底部停靠。滚动任一层，工具条都会跟随。
    </p>
  </section>
</template>

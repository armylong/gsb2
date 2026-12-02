<script setup lang="ts">
import { BOTTOM_BLOCKS } from '../../data/draft'
import TextBlock from '../TextBlock.vue'

const topBlocks = BOTTOM_BLOCKS.filter((b) => b.id.startsWith('sb-top'))
const targetBlock = BOTTOM_BLOCKS.find((b) => b.id === 'sb-target')!
</script>

<template>
  <section id="sample-bottom" class="sample-card sample-bottom" aria-labelledby="sample-bottom-title">
    <header class="sample-head">
      <div class="sample-heading">
        <span class="sample-tag tag-b">样例 B</span>
        <h3 id="sample-bottom-title">靠底部的跨行文字</h3>
      </div>
      <p class="sample-desc">
        440px 高的框用纵向弹性布局把目标段落压在底边；稿面越窄，这段文字折行越多。
        选中它跨多行的句子，观察工具条按当前框边界决定贴上方还是翻下方。
      </p>
    </header>

    <div class="bottom-frame" data-boundary data-scroll="false" aria-label="样例B 底部跨行文字框">
      <TextBlock v-for="b in topBlocks" :key="b.id" :block="b" />
      <div class="bottom-spacer" aria-hidden="true"></div>
      <div class="bottom-target-wrap">
        <span class="bottom-marker" aria-hidden="true">底边目标段 ↓</span>
        <TextBlock :block="targetBlock" />
      </div>
    </div>

    <p class="sample-tip">
      试法：点控制条「跳到样例 B」，把宽度滑块拖到 360px，再从「清晨的练习稿」拖选到段末「补完」。
      也可以先滚动页面让这个框贴近视口底部，制造上下空间都紧张的局面。
    </p>
  </section>
</template>

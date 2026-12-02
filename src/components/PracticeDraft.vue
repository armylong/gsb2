<script setup lang="ts">
import { DRAFT_BLOCKS, FOLDS } from '../data/draft'
import { ui } from '../stores/ui'
import TextBlock from './TextBlock.vue'
import CollapseNote from './CollapseNote.vue'
import NestedScrollSample from './samples/NestedScrollSample.vue'
import BottomCrossLineSample from './samples/BottomCrossLineSample.vue'

const blockById = new Map(DRAFT_BLOCKS.map((b) => [b.id, b]))
function block(id: string) {
  const b = blockById.get(id)
  if (!b) throw new Error(`missing block ${id}`)
  return b
}

/**
 * 点击稿面空白 / 普通文字后把焦点交给稿根（tabindex=-1），
 * 这样键盘选区与 Esc 归还焦点都有一个自然落点；
 * 点按钮、滑块等交互元素时不抢焦点。
 */
function onDraftClick(e: MouseEvent): void {
  const el = e.target instanceof Element ? e.target : null
  if (el?.closest('button, a, input, textarea, select, [tabindex]:not([tabindex="-1"])')) return
  ;(e.currentTarget as HTMLElement).focus({ preventScroll: true })
}
</script>

<template>
  <article
    class="draft"
    :class="{ 'debug-bounds': ui.debugBounds }"
    tabindex="-1"
    aria-label="练习稿正文"
    @click="onDraftClick"
  >
    <header class="draft-head">
      <p class="draft-kicker">写作练习稿 · 第三课</p>
      <h1 class="draft-title">把句子写“贴”在具体的地方</h1>
      <p class="draft-meta">
        选区工具条组件演示 · Vue 3 + TypeScript · 文案为原创示例，可随意选字标注
      </p>
    </header>

    <TextBlock :block="block('p-intro')" />
    <TextBlock :block="block('h-1')" />
    <TextBlock :block="block('p-1')" />
    <TextBlock :block="block('p-2')" />

    <!-- 正文里的窄栏：float 布局，宽稿面时文字环绕，窄稿面时自动堆叠 -->
    <aside class="narrow-column" data-boundary data-column aria-label="正文窄栏">
      <h3 class="narrow-title">窄栏 · 侧边批注</h3>
      <TextBlock :block="block('col-1')" />
      <TextBlock :block="block('col-2')" />
      <TextBlock :block="block('col-3')" />
    </aside>

    <div class="draft-after-column">
      <CollapseNote :fold="FOLDS[0]">
        <TextBlock :block="block('fold-rules-1')" />
        <TextBlock :block="block('fold-rules-2')" />
      </CollapseNote>

      <CollapseNote :fold="FOLDS[1]">
        <TextBlock :block="block('fold-hidden-target')" />
      </CollapseNote>

      <section
        class="scroll-box"
        data-boundary
        data-scroll
        tabindex="0"
        aria-label="可单独滚动的素材框"
      >
        <TextBlock :block="block('box-head')" />
        <TextBlock v-for="id in ['box-1', 'box-2', 'box-3', 'box-4', 'box-5', 'box-6']" :key="id" :block="block(id)" />
        <p class="scroll-box-foot">— 框内素材到此结束，继续滚动页面看后面的压力样例 —</p>
      </section>

      <TextBlock :block="block('p-end')" />

      <NestedScrollSample />
      <BottomCrossLineSample />

      <footer class="draft-end">
        <span>练习稿完</span>
        <span class="draft-end-hint">试试 Alt/Option + T 用键盘唤起工具条</span>
      </footer>
    </div>
  </article>
</template>

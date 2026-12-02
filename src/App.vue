<script setup lang="ts">
import ScenarioParentChild from './scenarios/ScenarioParentChild.vue'
import ScenarioClip from './scenarios/ScenarioClip.vue'
import ScenarioSiblings from './scenarios/ScenarioSiblings.vue'
import ScenarioContext from './scenarios/ScenarioContext.vue'
import CompareLab from './components/CompareLab.vue'

const navItems = [
  { href: '#scenario-parent', n: '01', label: '父层包住子层' },
  { href: '#scenario-clip', n: '02', label: '滚动区裁切' },
  { href: '#scenario-siblings', n: '03', label: '同层互挡' },
  { href: '#scenario-context', n: '04', label: '上下文制造' },
  { href: '#compare', n: '05', label: '对照预览' },
  { href: '#principles', n: '★', label: '原理速查' },
]

const principles = [
  {
    icon: '1',
    color: '#4f46e5',
    title: 'z-index 只在层叠上下文里排序',
    body: 'z-index 不是全局层级。每个层叠上下文内部独立排序；子元素的 z-index 再大，也被最近的上下文边界封装，对外只表现为祖先整体的层位。',
  },
  {
    icon: '2',
    color: '#d97706',
    title: '这些属性会新建层叠上下文',
    body: '定位元素且 <code>z-index</code> 非 auto；<code>position: fixed/sticky</code>；<code>opacity &lt; 1</code>；<code>transform</code> 非 none；<code>filter</code>、<code>isolation: isolate</code>、<code>mix-blend-mode</code>、<code>clip-path</code> 等。改这些属性等于重新画“层的边界”。',
  },
  {
    icon: '3',
    color: '#e11d48',
    title: 'overflow 管裁切，不管层序',
    body: '<code>overflow: hidden/auto/scroll/clip</code> 会裁掉超出 padding box 的后代（auto/scroll 可滚动查看），但它不创建层叠上下文、不改变 z-index 比较。“看不见”可能是被裁，也可能是被盖住——探测条会分开判定。',
  },
  {
    icon: '4',
    color: '#059669',
    title: '同上下文、同 z 值比 DOM 顺序',
    body: 'z-index 都是 auto（或数值相同且不涉及上下文封装）时，按文档树顺序绘制，靠后的元素在前面。网格/flex 子项即使 static，z-index 非 auto 也会生效并形成上下文。',
  },
  {
    icon: '5',
    color: '#0284c7',
    title: '命中探测要用实时坐标',
    body: '<code>document.elementsFromPoint(x, y)</code> 返回该点实际绘制的元素栈；坐标取事件的 clientX/Y 与 <code>getBoundingClientRect()</code>，页面或容器滚动后重新计算即可保持正确。',
  },
  {
    icon: '6',
    color: '#7c3aed',
    title: '排查提示框被挡的顺序',
    body: '① 选中提示框，沿参照列表向外找第一个「◈ 层叠上下文」；② 看它的层位是否低于隔壁卡片；③ 优先调那个祖先的 z-index / 定位，或去掉 opacity、transform 等上下文条件；④ 再检查 overflow 裁切；⑤ 最后才是提示框自身的 z-index。',
  },
]
</script>

<template>
  <div class="page">
    <header class="site-header">
      <span class="eyebrow">Vue 3 + TypeScript · 层叠遮挡交互练习</span>
      <h1>层叠遮挡实验室：<span class="grad">z-index 为什么救不了你的提示框</span></h1>
      <p class="lead">
        把三种最常见的遮挡情况做成可动手的演示区：<strong>父层包住子层</strong>、<strong>浮层超出滚动区被裁切</strong>、<strong>同层元素互相挡住</strong>，
        外加一个「层叠上下文制造机」和左右对照预览。点选任意样例元素，沿<strong>参照列表</strong>查看它往外每层的遮挡属性，
        实时调整 <code>z-index</code> / <code>position</code> / <code>opacity</code> / <code>transform</code> / <code>overflow</code>，
        鼠标移到交叠处即可看到该点真正盖在最前的是哪块——并区分「被裁切」与「叠在后面」。
      </p>
    </header>

    <nav class="topnav" aria-label="演示区导航">
      <a v-for="it in navItems" :key="it.href" class="nav-chip" :href="it.href">
        <span class="n">{{ it.n }}</span>{{ it.label }}
      </a>
    </nav>

    <main>
      <ScenarioParentChild />
      <ScenarioClip />
      <ScenarioSiblings />
      <ScenarioContext />
      <CompareLab />

      <section class="lab-card" id="principles">
        <header class="lab-head">
          <div class="lab-title-row">
            <span class="lab-no">★</span>
            <div>
              <h2>原理速查 · 把练习里的现象对上规范</h2>
              <p class="desc">每条都可以回到上面的样例里用两三次操作验证。</p>
            </div>
          </div>
        </header>
        <div class="principles">
          <article v-for="p in principles" :key="p.title" class="principle">
            <h3><span class="pi" :style="{ background: p.color }">{{ p.icon }}</span>{{ p.title }}</h3>
            <p v-html="p.body"></p>
          </article>
        </div>
      </section>
    </main>

    <footer class="page-footer">
      层叠遮挡实验室 · 全部判定基于浏览器实时计算样式与 <code>elementsFromPoint</code> 命中结果<br />
      建议操作：每个样例先点「一键复现」看检查判定，再手动改属性观察「层变化记录」
    </footer>
  </div>
</template>

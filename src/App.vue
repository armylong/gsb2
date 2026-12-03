<script setup lang="ts">
/**
 * App —— 演示外壳：在「短表单」与「两步展板表单」之间切换。
 * 两个表单各自持有独立的 ErrorHub / Controller，互不干扰。
 */
import { ref } from 'vue'
import ShortForm from './forms/ShortForm.vue'
import BoardWizardForm from './forms/BoardWizardForm.vue'
import ReuseGuide from './components/ReuseGuide.vue'

type ViewKey = 'short' | 'wizard'
const view = ref<ViewKey>('short')

const tabs: Array<{ key: ViewKey; label: string; sub: string }> = [
  { key: 'short', label: '表单 A · 短表单', sub: '单页 · 延迟查重' },
  { key: 'wizard', label: '表单 B · 两步展板表', sub: '折叠区 · 动态图注 · 条件项' },
]

const requirements = [
  '集中摘要并指明哪条图注',
  '点摘要展开/回步/聚焦，重排删除不失锚',
  '版面条件必填 + 双数值联算联动',
  '延迟检查旧结果不覆盖新状态',
  '下一项串联 + 纯键盘演练',
]
</script>

<template>
  <div class="app-shell">
    <header class="site-header">
      <div class="site-header__inner">
        <div class="brand">
          <span class="brand__mark" aria-hidden="true">板</span>
          <div>
            <p class="brand__name">展板表单 · 错误摘要与定位方案</p>
            <p class="brand__tech">Vue 3 + TypeScript · 可复用 error-nav 内核</p>
          </div>
        </div>
        <ul class="req-strip" aria-label="本方案覆盖的五项要求">
          <li v-for="(r, i) in requirements" :key="r" class="req-strip__item">
            <span class="req-strip__no" aria-hidden="true">{{ i + 1 }}</span>{{ r }}
          </li>
        </ul>
      </div>
    </header>

    <main class="site-main">
      <nav class="view-tabs" role="tablist" aria-label="选择示例表单">
        <button
          v-for="tab in tabs"
          :key="tab.key"
          type="button"
          role="tab"
          class="view-tabs__tab"
          :class="{ 'is-active': view === tab.key }"
          :aria-selected="view === tab.key"
          @click="view = tab.key"
        >
          <span class="view-tabs__label">{{ tab.label }}</span>
          <span class="view-tabs__sub">{{ tab.sub }}</span>
        </button>
      </nav>

      <ShortForm v-if="view === 'short'" />
      <BoardWizardForm v-else />

      <ReuseGuide />

      <footer class="site-footer">
        <p>
          本地演示数据与延迟检查均在 <code>src/mock/localChecks.ts</code> 中模拟；
          键盘演练脚本：<code>npm run e2e</code>；单元测试：<code>npm test</code>。
        </p>
      </footer>
    </main>
  </div>
</template>

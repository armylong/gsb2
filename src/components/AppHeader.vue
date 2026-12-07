<script setup lang="ts">
import Glyph from './Glyph.vue'
import SwitchButton from './SwitchButton.vue'
import { acceptance, resetAll, setView, type ViewKey } from '../state/acceptance'
import { useMediaQuery } from '../composables/useMediaQuery'

const forcedColors = useMediaQuery('(forced-colors: active)')
const moreContrast = useMediaQuery('(prefers-contrast: more)')
const darkScheme = useMediaQuery('(prefers-color-scheme: dark)')

const NAV: Array<{ key: ViewKey; label: string; icon: 'contrast' | 'clipboard' | 'book' }> = [
  { key: 'workbench', label: '对照验收台', icon: 'contrast' },
  { key: 'recipes', label: '验收剧本', icon: 'clipboard' },
  { key: 'source', label: '指标与来源', icon: 'book' },
]

const DRILLS = [
  {
    key: 'collision' as const,
    title: '状态同色预设',
    hint: '选中/开启/焦点/悬停颜色压成同一墨色',
  },
  {
    key: 'iconFillOff' as const,
    title: '关闭图标填充',
    hint: '实心图形退化为轮廓，检验轮廓与文字兜底',
  },
  {
    key: 'systemBorders' as const,
    title: '边框套用系统色',
    hint: '所有边框改用 CanvasText 系统文字色',
  },
]
</script>

<template>
  <header class="app-header">
    <div class="app-header-row">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">
          <Glyph name="contrast" :stroke-width="2.2" />
        </span>
        <div class="brand-text">
          <h1>课程图例与开关 · 高对比验收台</h1>
          <p>Vue 3 + TypeScript · 状态不靠颜色单通道表达 · 普通视觉 / 对照视觉同状态联动</p>
        </div>
      </div>

      <nav class="main-nav" aria-label="主导航">
        <button
          v-for="item in NAV"
          :key="item.key"
          type="button"
          class="nav-btn"
          :class="{ 'nav-btn--active': acceptance.view === item.key }"
          :aria-current="acceptance.view === item.key ? 'page' : undefined"
          @click="setView(item.key)"
        >
          <Glyph :name="item.icon" :stroke-width="2.2" class="nav-icon" />
          {{ item.label }}
        </button>
      </nav>
    </div>

    <div class="env-row" aria-label="浏览器高对比环境实时状态">
      <span class="env-live-dot" :class="{ 'is-on': forcedColors }" aria-hidden="true"></span>
      <span class="env-text">
        浏览器媒体实测：
        <strong :class="forcedColors ? 'env-value--on' : ''">forced-colors {{ forcedColors ? 'active' : 'off' }}</strong>
        ｜ <strong :class="moreContrast ? 'env-value--on' : ''">prefers-contrast {{ moreContrast ? 'more' : 'default' }}</strong>
        ｜ <strong>color-scheme {{ darkScheme ? 'dark' : 'light' }}</strong>
      </span>
      <button type="button" class="env-link" @click="setView('source')">如何在浏览器里开启 →</button>
    </div>

    <div class="drill-bar" role="region" aria-label="验收演练开关（测试注入）">
      <div class="drill-bar-label">
        <Glyph name="gauge" :stroke-width="2.4" class="drill-bar-icon" />
        <div>
          <strong>演练开关</strong>
          <span>故障注入，仅用于验收，不属于课程页真实样式</span>
        </div>
      </div>

      <div class="drill-items">
        <div v-for="d in DRILLS" :key="d.key" class="drill-item">
          <SwitchButton
            :checked="acceptance.drills[d.key]"
            :label="d.title"
            size="sm"
            @update:checked="acceptance.drills[d.key] = $event"
          />
          <div class="drill-item-text">
            <span class="drill-item-title">{{ d.title }}</span>
            <span class="drill-item-hint">{{ d.hint }}</span>
          </div>
        </div>
      </div>

      <button type="button" class="btn btn--reset" @click="resetAll">
        <Glyph name="reset" :stroke-width="2.4" class="btn-icon" />
        全部复位
      </button>
    </div>
  </header>
</template>

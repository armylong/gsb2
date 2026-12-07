<script setup lang="ts">
import Glyph from '../components/Glyph.vue'
import StageColumn from '../components/StageColumn.vue'
import { acceptance, setStage } from '../state/acceptance'
import type { StageMode } from '../state/acceptance'

const TABS: Array<{ key: StageMode; label: string; desc: string }> = [
  { key: 'normal', label: '普通视觉', desc: '课程页默认令牌' },
  { key: 'contrast', label: '高对比对照', desc: '系统色模拟' },
]
</script>

<template>
  <div class="workbench">
    <!-- 窄屏栏切换器：宽屏通过 CSS 隐藏，两栏始终同显 -->
    <div class="stage-tabs" role="tablist" aria-label="窄屏视觉栏切换">
      <button
        v-for="t in TABS"
        :key="t.key"
        type="button"
        role="tab"
        class="stage-tab"
        :class="{ 'stage-tab--active': acceptance.stage === t.key }"
        :aria-selected="acceptance.stage === t.key"
        @click="setStage(t.key)"
      >
        <Glyph :name="t.key === 'normal' ? 'eye' : 'contrast'" :stroke-width="2.2" class="stage-tab-icon" />
        <span class="stage-tab-text">
          <strong>{{ t.label }}</strong>
          <small>{{ t.desc }}</small>
        </span>
      </button>
    </div>

    <div class="stage-grid">
      <StageColumn
        mode="normal"
        title="普通视觉栏"
        subtitle="课程页默认浅色样式令牌：品牌蓝主色、淡边框卡片。这是最初“只加了一圈淡边”的那种视觉。"
        badge="真实网页样式基线"
      />
      <StageColumn
        mode="contrast"
        title="高对比对照栏"
        subtitle="用 Canvas / CanvasText / Highlight / HighlightText / ButtonFace / GrayText 系统色关键字重映射，等价于浏览器 forced-colors 的配色策略。"
        badge="系统色对照（页内可直接开）"
      />
    </div>

    <p class="workbench-hint">
      两栏状态实时同步；桌面宽屏下各自独立滚动、焦点互不干扰。窄屏（≤1079px）用上方切换器轮换查看同一状态，
      切回时恢复该栏的滚动位置与焦点。
    </p>
  </div>
</template>

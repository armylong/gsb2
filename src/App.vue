<script setup lang="ts">
import { state, act } from './store'
import { SAMPLES } from './samples'
import BedBoard from './components/BedBoard.vue'
import CellDetail from './components/CellDetail.vue'
import TimelineChart from './components/TimelineChart.vue'
import GapExplorer from './components/GapExplorer.vue'
import FixAdvisor from './components/FixAdvisor.vue'
import EditorPanel from './components/EditorPanel.vue'

function onResetOriginal(): void {
  if (
    act.isDirty() &&
    !window.confirm('回到原计划将丢弃当前样例上的全部修改（已保存到浏览器的存档仍保留）。确定回到原计划吗？')
  ) {
    return
  }
  act.resetToOriginal()
}

/** 重复点击当前样例 Tab 不重置；切换到另一套样例才载入 */
function onSelectSample(id: string): void {
  if (id === state.sampleId) return
  act.loadSample(id)
}
</script>

<template>
  <div class="wrap">
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="6.6" r="3.1" fill="#ffffff" opacity="0.95" />
            <circle cx="12" cy="17.4" r="3.1" fill="#ffffff" opacity="0.8" />
            <circle cx="6.6" cy="12" r="3.1" fill="#ffffff" opacity="0.85" />
            <circle cx="17.4" cy="12" r="3.1" fill="#ffffff" opacity="0.85" />
            <circle cx="12" cy="12" r="2.5" fill="#f2c14e" />
          </svg>
        </div>
        <div>
          <h1>校门口花坛 · 春到秋空档规划</h1>
          <p>Vue 3 + TypeScript ｜ 俯视格子 × 全季时间条 ｜ 两套样例各能走完一季</p>
        </div>
      </div>

      <div class="seg sample-switch" role="tablist" aria-label="样例选择">
        <button
          v-for="s in SAMPLES"
          :key="s.id"
          type="button"
          :class="{ active: state.sampleId === s.id }"
          @click="onSelectSample(s.id)"
        >
          <span class="ss-name">{{ s.name }}</span>
          <span class="ss-sub">{{ s.tagline.split(' · ')[0] }}</span>
        </button>
      </div>

      <div class="topbar-actions">
        <span v-if="state.hasSave" class="save-status">
          <span class="ok-dot"></span>已保存 {{ act.savedTimeLabel() }}
        </span>
        <button type="button" class="btn btn-primary" @click="act.saveTrial">💾 保存当前试法</button>
        <button type="button" class="btn" :disabled="!state.hasSave" @click="act.restoreTrial">
          ↩ 恢复存档
        </button>
        <button type="button" class="btn" @click="onResetOriginal">回到原计划</button>
      </div>
    </header>

    <div class="layout">
      <main class="main-col">
        <BedBoard />
        <CellDetail />
        <TimelineChart />
        <GapExplorer />
        <FixAdvisor />
      </main>

      <aside class="side-col" aria-label="编辑与模拟面板">
        <EditorPanel />
      </aside>
    </div>

    <footer class="page-footer">
      植物与日期均为虚构演示数据（2027 季，3 月 1 日 — 11 月中下旬）。花期按半开区间
      [开始日, 开始日 + 持续天数) 计算；俯视格子、全季时间条、空档查询与调期预览共用同一计算引擎，
      因此跨月花期、只交接一天等边界在所有视图中保持一致。<br />
      编辑先作用于「当前试法」；「保存当前试法」写入本机浏览器 localStorage，「回到原计划」恢复样例原始安排。
    </footer>
  </div>

  <div class="toast" :class="{ show: !!state.toast }" role="status">{{ state.toast }}</div>
</template>

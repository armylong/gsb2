<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import PresetBar from './components/PresetBar.vue'
import TransportBar from './components/TransportBar.vue'
import ChannelCard from './components/ChannelCard.vue'
import SamplingCard from './components/SamplingCard.vue'
import ScaleCard from './components/ScaleCard.vue'
import ReferenceCard from './components/ReferenceCard.vue'
import TimeChart from './components/TimeChart.vue'
import XYChart from './components/XYChart.vue'
import PhasePanel from './components/PhasePanel.vue'
import InspectPanel from './components/InspectPanel.vue'
import ReferenceCompare from './components/ReferenceCompare.vue'
import {
  state,
  startPlaybackLoop,
  stepBy,
  togglePlay,
  resetAll,
  downloadJson,
  downloadCsv,
} from './core/store'

function onKeydown(e: KeyboardEvent): void {
  const t = e.target as HTMLElement | null
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
  if (e.code === 'Space') {
    e.preventDefault()
    togglePlay()
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault()
    stepBy(e.shiftKey ? -10 : -1)
  } else if (e.key === 'ArrowRight') {
    e.preventDefault()
    stepBy(e.shiftKey ? 10 : 1)
  }
}

onMounted(() => {
  startPlaybackLoop()
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <svg class="brand-logo" viewBox="0 0 48 48" aria-hidden="true">
          <rect x="1" y="1" width="46" height="46" rx="11" fill="#0e1729" stroke="#24344f" />
          <ellipse cx="24" cy="24" rx="17" ry="8.5" transform="rotate(-24 24 24)" fill="none" stroke="#3fc6d8" stroke-width="2.2" />
          <ellipse cx="24" cy="24" rx="17" ry="8.5" transform="rotate(-24 24 24)" fill="none" stroke="#e8b04b" stroke-width="1.1" stroke-dasharray="3 3" opacity="0.8" />
          <circle cx="38.5" cy="16.5" r="3" fill="#f8fafc" stroke="#0b1220" stroke-width="1.5" />
        </svg>
        <div class="brand-text">
          <h1>李萨如图 · 相位差实验台</h1>
          <p>两路正弦练习信号 · 时间波形与 XY 图探针联动 · 峰时刻/截距双法复查 · 采样诊断 · 参照对比 · 本地下载</p>
        </div>
      </div>
      <div class="top-actions">
        <span class="local-badge">● 纯本地生成，无网络请求</span>
        <button class="btn ghost" @click="resetAll">恢复默认</button>
        <button class="btn secondary" @click="downloadCsv">下载 CSV</button>
        <button class="btn primary" @click="downloadJson">下载采样 JSON</button>
      </div>
    </header>

    <PresetBar />

    <main class="layout">
      <aside class="sidebar">
        <ChannelCard :channel="1" />
        <ChannelCard :channel="2" />
        <SamplingCard />
        <ScaleCard />
        <ReferenceCard />
      </aside>

      <section class="stage">
        <TransportBar />
        <div class="charts-grid">
          <TimeChart />
          <XYChart />
        </div>
        <div class="analysis-grid">
          <PhasePanel />
          <InspectPanel />
          <ReferenceCompare />
        </div>
      </section>
    </main>

    <footer class="page-foot">
      <span>所有波形均为参数化生成的练习信号（正弦），采样、峰检测与相位计算在浏览器内完成。</span>
      <span>快捷键：空格 播放/暂停 · ←/→ 逐点（Shift ×10）</span>
    </footer>

    <transition name="toast">
      <div v-if="state.notice" class="toast">{{ state.notice }}</div>
    </transition>
  </div>
</template>

<style scoped>
.app-shell {
  max-width: 1720px;
  margin: 0 auto;
  padding: 16px 18px 28px;
}
.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
  flex-wrap: wrap;
}
.brand {
  display: flex;
  align-items: center;
  gap: 13px;
  min-width: 0;
}
.brand-logo {
  width: 46px;
  height: 46px;
  flex: none;
  filter: drop-shadow(0 4px 12px rgba(0, 0, 0, 0.45));
}
.brand-text h1 {
  margin: 0;
  font-size: 21px;
  font-weight: 750;
  letter-spacing: 0.01em;
  color: var(--ink-1);
}
.brand-text p {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--ink-3);
  line-height: 1.5;
}
.top-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.local-badge {
  font-size: 11px;
  color: var(--good);
  font-family: var(--mono);
  margin-right: 4px;
  white-space: nowrap;
}
.btn {
  font-size: 13px;
  font-weight: 600;
  padding: 9px 15px;
  border-radius: 9px;
  cursor: pointer;
  border: 1px solid transparent;
  transition: transform 0.12s, box-shadow 0.15s, background 0.15s, border-color 0.15s;
  white-space: nowrap;
}
.btn:active {
  transform: translateY(1px);
}
.btn.primary {
  background: linear-gradient(160deg, #2f7fa8, #155e75);
  border-color: rgba(63, 198, 216, 0.5);
  color: #ecfeff;
  box-shadow: 0 6px 18px rgba(14, 140, 163, 0.3);
}
.btn.primary:hover {
  box-shadow: 0 8px 22px rgba(14, 140, 163, 0.45);
}
.btn.secondary {
  background: rgba(122, 162, 247, 0.14);
  border-color: rgba(122, 162, 247, 0.45);
  color: #cdd9ff;
}
.btn.secondary:hover {
  background: rgba(122, 162, 247, 0.24);
}
.btn.ghost {
  background: var(--field);
  border-color: var(--border);
  color: var(--ink-2);
}
.btn.ghost:hover {
  border-color: var(--ink-3);
  color: var(--ink-1);
}
.layout {
  display: grid;
  grid-template-columns: 348px minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}
.sidebar {
  display: flex;
  flex-direction: column;
  gap: 14px;
  position: sticky;
  top: 12px;
  max-height: calc(100vh - 24px);
  overflow-y: auto;
  padding-right: 2px;
  scrollbar-width: thin;
  scrollbar-color: #2a3a58 transparent;
}
.sidebar::-webkit-scrollbar {
  width: 8px;
}
.sidebar::-webkit-scrollbar-thumb {
  background: #2a3a58;
  border-radius: 4px;
}
.stage {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.charts-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.analysis-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  align-items: start;
}
.page-foot {
  margin-top: 22px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--ink-3);
}
.toast {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  background: rgba(13, 22, 40, 0.95);
  border: 1px solid rgba(122, 162, 247, 0.5);
  color: var(--ink-1);
  font-size: 13px;
  padding: 10px 18px;
  border-radius: 10px;
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.55);
  z-index: 100;
  max-width: 90vw;
}
.toast-enter-active,
.toast-leave-active {
  transition: opacity 0.25s, transform 0.25s;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateX(-50%) translateY(8px);
}
@media (max-width: 1280px) {
  .layout {
    grid-template-columns: 320px minmax(0, 1fr);
  }
  .charts-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 1080px) {
  .layout {
    grid-template-columns: 1fr;
  }
  .sidebar {
    position: static;
    max-height: none;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
  }
  .analysis-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 720px) {
  .app-shell {
    padding: 12px 10px 24px;
  }
  .sidebar {
    grid-template-columns: 1fr;
  }
  .brand-text h1 {
    font-size: 17px;
  }
  .local-badge {
    width: 100%;
  }
}
</style>

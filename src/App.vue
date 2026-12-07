<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import MockSource from './components/MockSource.vue'
import RingOverview from './components/RingOverview.vue'
import ClipList from './components/ClipList.vue'
import ManifestReview from './components/ManifestReview.vue'
import ScenarioBar from './components/ScenarioBar.vue'
import { markNow, pauseSource, state } from './core/state'

function onKey(e: KeyboardEvent): void {
  const target = e.target as HTMLElement | null
  if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
  if (e.key.toLowerCase() === 'm') {
    e.preventDefault()
    markNow()
  }
  if (e.key.toLowerCase() === 'p' && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault()
    if (!state.sourceStopped && state.running) pauseSource()
  }
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="app">
    <header class="topbar">
      <div class="brand">
        <span class="logo" aria-hidden="true">
          <i /><i /><i />
        </span>
        <div>
          <h1>FrameWatch</h1>
          <p>布景试片回看台 · 本地模拟源 · 不接摄像头</p>
        </div>
      </div>
      <div class="hintbar tiny muted">
        按 <kbd>M</kbd> 打标记 · <kbd>P</kbd> 暂停/继续 · 主画面运行时右侧片段仍可独立回看
      </div>
    </header>

    <main class="layout">
      <div class="col-main">
        <MockSource />
        <RingOverview />
        <ScenarioBar />
      </div>
      <div class="col-side">
        <ClipList />
        <ManifestReview />
      </div>
    </main>
  </div>
</template>

<style scoped>
.app { max-width: 1440px; margin: 0 auto; padding: 18px 20px 40px; }
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 6px 2px 16px; flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 11px; }
.logo { display: flex; gap: 3px; padding: 6px; background: var(--surface-2); border: 1px solid var(--hair); border-radius: 9px; }
.logo i { width: 7px; height: 18px; border-radius: 2px; background: #3987e5; }
.logo i:nth-child(2) { background: #d95926; height: 12px; align-self: flex-end; }
.logo i:nth-child(3) { background: #199e70; height: 15px; align-self: center; }
.brand h1 { margin: 0; font-size: 17px; letter-spacing: 0.01em; }
.brand p { margin: 0; font-size: 11px; color: var(--muted); }
.hintbar kbd { font-family: var(--mono); font-size: 10px; padding: 1px 5px; border: 1px solid var(--hair-strong); border-radius: 4px; color: var(--ink-2); }
.layout { display: grid; grid-template-columns: minmax(0, 1.18fr) minmax(360px, 0.82fr); gap: 14px; align-items: start; }
.col-main, .col-side { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
@media (max-width: 1040px) { .layout { grid-template-columns: 1fr; } }
</style>

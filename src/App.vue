<script setup lang="ts">
import { lab, resetAll } from './state/lab'
import LabView from './views/LabView.vue'
import CompareView from './views/CompareView.vue'
import CasesView from './views/CasesView.vue'

const tabs = [
  { id: 'lab' as const, label: '① 练习台', desc: '嵌套卡片 · 规则命中与逐属性胜负' },
  { id: 'compare' as const, label: '② 双栏对照', desc: '锁定参照 · 换层顺序 · 三项对比' },
  { id: 'cases' as const, label: '③ 样例核验', desc: '难猜陷阱 + 浏览器标准答案' },
]
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
            <rect x="3" y="3" width="13" height="13" rx="3" stroke="#fff" stroke-width="2" />
            <rect x="8" y="8" width="13" height="13" rx="3" fill="rgba(255,255,255,0.25)" stroke="#fff" stroke-width="2" />
          </svg>
        </span>
        <div class="brand-text">
          <h1>Cascade Lab <span>CSS 层叠优先级练习台</span></h1>
          <p>Vue 3 + TypeScript · 规则数据同源生成真实样式 · 引擎判定与 getComputedStyle 互验</p>
        </div>
      </div>

      <nav class="tab-nav" aria-label="主导航">
        <button
          v-for="t in tabs"
          :key="t.id"
          type="button"
          class="tab-btn"
          :class="{ active: lab.tab === t.id }"
          @click="lab.tab = t.id"
        >
          <span class="tab-label">{{ t.label }}</span>
          <span class="tab-desc">{{ t.desc }}</span>
        </button>
      </nav>

      <button type="button" class="btn btn-reset-all" title="还原练习台与对照锁定" @click="resetAll()">
        ↺ 全部重置
      </button>
    </header>

    <main class="app-main">
      <LabView v-if="lab.tab === 'lab'" />
      <CompareView v-else-if="lab.tab === 'compare'" />
      <CasesView v-else />
    </main>

    <footer class="app-footer">
      所有预览样式均由右侧规则配置实时生成注入；分析引擎按「重要性 → 特异性 → 顺序」独立判定，
      并在每个属性旁显示浏览器 <code>getComputedStyle</code> 实测值用于现场核对。
    </footer>
  </div>
</template>

<style>
.app-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
}
.app-header {
  position: sticky;
  top: 0;
  z-index: 50;
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 10px 22px;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--line);
  box-shadow: 0 1px 0 rgba(15, 23, 42, 0.02);
  flex-wrap: wrap;
}
.brand {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
}
.brand-mark {
  width: 40px;
  height: 40px;
  border-radius: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, #6366f1, #8b5cf6 60%, #d946ef);
  box-shadow: 0 6px 16px -6px rgba(99, 102, 241, 0.7);
}
.brand-text h1 {
  font-size: 16.5px;
  font-weight: 900;
  letter-spacing: -0.01em;
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.brand-text h1 span {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink-3);
}
.brand-text p {
  font-size: 11px;
  color: var(--ink-4);
  margin-top: 1px;
}
.tab-nav {
  display: flex;
  gap: 6px;
  margin-left: auto;
  background: #f1f5f9;
  border: 1px solid var(--line);
  border-radius: 13px;
  padding: 4px;
}
.tab-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  padding: 6px 14px;
  border-radius: 10px;
  transition: all 0.15s ease;
  text-align: left;
}
.tab-btn .tab-label {
  font-size: 13px;
  font-weight: 900;
  color: var(--ink-2);
}
.tab-btn .tab-desc {
  font-size: 10.5px;
  color: var(--ink-4);
  white-space: nowrap;
}
.tab-btn:hover {
  background: rgba(255, 255, 255, 0.7);
}
.tab-btn.active {
  background: #fff;
  box-shadow: var(--shadow-sm);
}
.tab-btn.active .tab-label {
  color: var(--accent-ink);
}
.tab-btn.active .tab-desc {
  color: var(--accent);
}
.btn-reset-all {
  flex: none;
}
.app-main {
  flex: 1;
  width: 100%;
  max-width: 1720px;
  margin: 0 auto;
  padding: 16px 22px 28px;
}
.app-footer {
  border-top: 1px solid var(--line);
  background: #fff;
  padding: 14px 22px;
  text-align: center;
  font-size: 11.5px;
  color: var(--ink-4);
  line-height: 1.7;
}
@media (max-width: 1280px) {
  .app-header {
    gap: 10px;
  }
  .tab-nav {
    order: 3;
    width: 100%;
    margin-left: 0;
    overflow-x: auto;
  }
  .tab-btn {
    flex: 1;
  }
  .btn-reset-all {
    margin-left: auto;
  }
}
</style>

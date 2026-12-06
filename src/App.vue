<script setup lang="ts">
import { computed } from 'vue'
import ScoreStrip from './components/ScoreStrip.vue'
import ExpansionStrip from './components/ExpansionStrip.vue'
import StepperPanel from './components/StepperPanel.vue'
import MarksPanel from './components/MarksPanel.vue'
import IssuesBanner from './components/IssuesBanner.vue'
import PrintSheet from './components/PrintSheet.vue'
import { EXERCISES } from './core/presets'
import {
  REPEAT_ROLES,
  VOLTA_ROLES,
  cancelPicker,
  loadExercise,
  openPrint,
  state,
} from './core/store'

const pickerRoles = computed(() =>
  state.picker ? (state.picker.mode === 'repeat' ? REPEAT_ROLES : VOLTA_ROLES) : [],
)
const currentRole = computed(() =>
  state.picker ? pickerRoles.value[state.picker.step] ?? null : null,
)

function resetCurrent(): void {
  loadExercise(state.exerciseId)
}
</script>

<template>
  <div class="app-shell">
    <header class="site-header">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" width="30" height="30">
            <path d="M6 8 V24" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />
            <path d="M11 8 V24" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />
            <circle cx="20" cy="12" r="2.1" fill="currentColor" />
            <circle cx="20" cy="20" r="2.1" fill="currentColor" />
            <path d="M24 8 C 30 12, 30 20, 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
          </svg>
        </span>
        <div class="brand-text">
          <h1>读谱顺序核对页</h1>
          <p>乐团排练 · 反复记号 / 第一第二房 / 内层反复</p>
        </div>
      </div>
      <div class="header-actions">
        <span class="tech-badge">Vue 3 · TypeScript</span>
        <button type="button" class="btn btn-primary btn-print" @click="openPrint">
          🖨 打印演奏顺序
        </button>
      </div>
    </header>

    <div class="container">
      <nav class="exercise-bar" aria-label="内置练习与画布">
        <div class="exercise-tabs" role="tablist">
          <button
            v-for="ex in EXERCISES"
            :key="ex.id"
            type="button"
            role="tab"
            :aria-selected="state.exerciseId === ex.id"
            class="exercise-tab"
            :class="{ 'is-active': state.exerciseId === ex.id }"
            @click="loadExercise(ex.id)"
          >
            {{ ex.name }}
          </button>
        </div>
        <div class="exercise-side">
          <span class="exercise-tagline">{{ state.exerciseTagline }}</span>
          <button type="button" class="btn btn-ghost btn-reset" title="放弃当前修改，恢复该练习的初始内容" @click="resetCurrent">
            ↺ 重置本练习
          </button>
        </div>
      </nav>

      <div v-if="state.picker" class="picker-bar" role="status" aria-live="polite">
        <div class="picker-main">
          <span class="picker-mode">
            {{ state.picker.mode === 'repeat' ? '挑简单反复' : '挑两遍换结尾' }}
          </span>
          <span class="picker-step">第 {{ state.picker.step + 1 }} / {{ pickerRoles.length }} 步</span>
          <strong class="picker-role">{{ currentRole?.label }}</strong>
          <span class="picker-hint">{{ currentRole?.hint }}</span>
          <span v-if="state.picker.error" class="picker-error">⚠ {{ state.picker.error }}</span>
        </div>
        <div class="picker-right">
          <span class="picker-dots" aria-hidden="true">
            <i
              v-for="(r, i) in pickerRoles"
              :key="r.key"
              class="picker-dot"
              :class="{ done: i < state.picker!.step, current: i === state.picker!.step }"
            ></i>
          </span>
          <button type="button" class="btn btn-ghost" @click="cancelPicker">取消</button>
        </div>
      </div>

      <IssuesBanner />

      <ScoreStrip />

      <div class="layout-grid">
        <ExpansionStrip />
        <StepperPanel />
      </div>

      <MarksPanel />

      <footer class="site-footer">
        <p>
          所有编辑都在本地浏览器完成；记号与小节用稳定 id 关联，移动小节不会让标号或记号错位。
          非法配置会保留上一次有效展开，方便课堂上对照。
        </p>
      </footer>
    </div>

    <PrintSheet />
  </div>
</template>

<style scoped>
.app-shell {
  min-height: 100vh;
}
.site-header {
  background:
    radial-gradient(1200px 220px at 15% -60%, rgba(217, 119, 87, 0.22), transparent 60%),
    linear-gradient(120deg, #2f281c 0%, #43382a 55%, #57462f 100%);
  color: #fbf7ee;
  padding: 16px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  border-bottom: 3px solid #b4452f;
}
.brand {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}
.brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 46px;
  border-radius: 12px;
  background: rgba(255, 248, 240, 0.12);
  border: 1px solid rgba(255, 248, 240, 0.25);
  color: #f0c9a8;
  flex: none;
}
.brand-text h1 {
  margin: 0;
  font-family: var(--font-serif);
  font-size: 22px;
  letter-spacing: 0.06em;
  color: #fbf7ee;
}
.brand-text p {
  margin: 3px 0 0;
  font-size: 12.5px;
  color: #d8cdb2;
  letter-spacing: 0.04em;
}
.header-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
}
.tech-badge {
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.05em;
  color: #e8dcc2;
  border: 1px solid rgba(232, 220, 194, 0.4);
  border-radius: 999px;
  padding: 5px 12px;
}
.btn-print {
  background: #d97757;
  border-color: #d97757;
  color: #fff8f0;
  font-size: 14px;
  padding: 10px 18px;
}
.btn-print:hover {
  background: #c25e3f;
  border-color: #c25e3f;
}

.container {
  max-width: 1320px;
  margin: 0 auto;
  padding: 18px 22px 48px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.exercise-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}
.exercise-tabs {
  display: inline-flex;
  background: #ece2cb;
  border: 1px solid #ddcfae;
  border-radius: 14px;
  padding: 4px;
  gap: 4px;
  flex-wrap: wrap;
}
.exercise-tab {
  border: none;
  background: transparent;
  border-radius: 10px;
  padding: 9px 16px;
  font-size: 13.5px;
  font-weight: 700;
  color: #6f6249;
  cursor: pointer;
  font-family: inherit;
  transition: all 0.15s ease;
}
.exercise-tab:hover {
  color: var(--accent);
}
.exercise-tab.is-active {
  background: #fffdf8;
  color: var(--accent);
  box-shadow: 0 2px 8px rgba(74, 58, 32, 0.14);
}
.exercise-side {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.exercise-tagline {
  font-size: 12.5px;
  color: var(--muted);
}
.btn-reset {
  font-size: 12.5px;
  padding: 7px 12px;
}

.picker-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  background: linear-gradient(120deg, #fff4ef, #fde7dd);
  border: 1.5px solid #e0a083;
  border-radius: 14px;
  padding: 12px 16px;
  box-shadow: 0 4px 14px rgba(180, 69, 47, 0.1);
}
.picker-main {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 13px;
}
.picker-mode {
  background: var(--accent);
  color: #fff8f0;
  font-weight: 800;
  font-size: 12px;
  border-radius: 999px;
  padding: 3px 12px;
}
.picker-step {
  font-weight: 800;
  color: #9a3412;
  font-variant-numeric: tabular-nums;
}
.picker-role {
  color: #2f281c;
  font-size: 14px;
}
.picker-hint {
  color: #7c4a38;
  font-size: 12.5px;
}
.picker-error {
  flex-basis: 100%;
  color: #b91c1c;
  font-weight: 700;
  font-size: 12.5px;
}
.picker-right {
  display: flex;
  align-items: center;
  gap: 12px;
}
.picker-dots {
  display: inline-flex;
  gap: 6px;
}
.picker-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #e6c9bb;
  transition: all 0.15s ease;
}
.picker-dot.done {
  background: #d97757;
}
.picker-dot.current {
  background: var(--accent);
  transform: scale(1.35);
  box-shadow: 0 0 0 3px rgba(180, 69, 47, 0.2);
}

.layout-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.9fr) minmax(320px, 1fr);
  gap: 18px;
  align-items: start;
}

.site-footer {
  text-align: center;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.8;
  padding: 8px 20px 0;
}
.site-footer p {
  margin: 0;
}

@media (max-width: 1080px) {
  .layout-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .tech-badge {
    display: none;
  }
}
@media (max-width: 640px) {
  .site-header {
    padding: 14px 16px;
    flex-wrap: wrap;
  }
  .brand-text h1 {
    font-size: 19px;
  }
  .container {
    padding: 14px 12px 40px;
  }
  .exercise-side {
    width: 100%;
    justify-content: space-between;
  }
}
</style>

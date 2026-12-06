<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { createDemoStore, type DemoStore } from './store'
import ComparePanes from './components/ComparePanes.vue'
import DeviceControls from './components/DeviceControls.vue'
import SampleTable from './components/SampleTable.vue'
import FitDiagnostics from './components/FitDiagnostics.vue'
import BadSamplePanel from './components/BadSamplePanel.vue'
import TestAndSave from './components/TestAndSave.vue'
import SampleSettings from './components/SampleSettings.vue'
import RotationDrill from './components/RotationDrill.vue'

const store = createDemoStore()
const s = store as DemoStore

const hasSaved = ref(false)

onMounted(() => {
  try {
    hasSaved.value = localStorage.getItem('touch-cal-demo/v1') !== null
  } catch {
    hasSaved.value = false
  }
})

function toggleTheme() {
  s.theme = s.theme === 'light' ? 'dark' : 'light'
  document.documentElement.dataset.theme = s.theme
}

const presetName = computed(() => s.preset.name)

const steps = [
  { id: 1, title: '看偏差', body: '拖动偏移 / 缩放 / 倾斜滑块，观察左侧原始读数怎么离开目标点。' },
  { id: 2, title: '逐点标定', body: '右键区域里点目标点，或在表格里“重做”某一点；每个读数都可追溯到目标。' },
  { id: 3, title: '查测试点', body: '用菱形测试点，或直接在右侧点出自由点，看标定后箭头还剩下多少。' },
  { id: 4, title: '禁用坏样本', body: '把一对歪读数分别禁用，比较其他点与测试点的误差变化。' },
  { id: 5, title: '存 / 开', body: '保存 JSON 再打开，样本、排除项、测试点都会恢复。' },
]
const activeStep = ref(1)
</script>

<template>
  <div class="app">
    <header class="topbar">
      <div class="brand">
        <h1 class="app-title">触摸屏标定演示</h1>
        <p class="app-sub">操作培训 · 用鼠标点一圈，看校准到底有没有用</p>
      </div>
      <div class="top-actions">
        <span class="chip preset-chip">场景：{{ presetName }}</span>
        <button class="btn btn-sm btn-ghost" :aria-pressed="s.theme === 'dark'" @click="toggleTheme">
          {{ s.theme === 'dark' ? '浅色' : '深色' }}
        </button>
      </div>
    </header>

    <main class="layout">
      <div class="main-col">
        <nav class="steps" aria-label="演示步骤">
          <button
            v-for="step in steps"
            :key="step.id"
            class="step"
            :class="{ active: activeStep === step.id }"
            :aria-current="activeStep === step.id ? 'step' : undefined"
            @click="activeStep = step.id"
          >
            <span class="step-num">{{ step.id }}</span>
            <span class="step-copy">
              <span class="step-title">{{ step.title }}</span>
              <span class="step-body">{{ step.body }}</span>
            </span>
          </button>
        </nav>

        <ComparePanes :store="s" />
      </div>

      <aside class="side-col" aria-label="控制区">
        <DeviceControls :store="s" />
        <SampleSettings :store="s" />
        <SampleTable :store="s" />
        <FitDiagnostics :store="s" />
        <BadSamplePanel :store="s" />
        <TestAndSave :store="s" />
        <RotationDrill :store="s" />
        <p v-if="hasSaved" class="tiny muted">浏览器里已有一次本地保存，可在“保存 / 重新打开”处恢复。</p>
      </aside>
    </main>
  </div>
</template>

<style scoped>
.app {
  max-width: 1480px;
  margin: 0 auto;
  padding: 16px 20px 40px;
}

.topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 2px 14px;
}

.app-title {
  margin: 0;
  font-size: 21px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.app-sub {
  margin: 2px 0 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.top-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(330px, 420px);
  gap: 16px;
  align-items: start;
}

.main-col,
.side-col {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.steps {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 8px;
}

.step {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  text-align: left;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel);
  transition: border-color 120ms ease, background 120ms ease;
}

.step:hover {
  border-color: var(--series-1);
}

.step.active {
  border-color: var(--series-1);
  background: var(--accent-wash);
}

.step-num {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--series-1);
  color: #fff;
  font-size: 11.5px;
  font-weight: 700;
}

.step-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.step-title {
  font-size: 12.5px;
  font-weight: 650;
}

.step-body {
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.tiny {
  font-size: 11.5px;
  margin: 0;
  padding-left: 2px;
}

@media (max-width: 1080px) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

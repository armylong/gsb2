<script setup lang="ts">
import { computed } from 'vue'
import { EXERCISES } from '../pattern/catalog'
import { store, loadScenario } from '../store'
import SeamCheckPanel from './SeamCheckPanel.vue'
import PointEditorPanel from './PointEditorPanel.vue'
import TrialPanel from './TrialPanel.vue'
import DiffPanel from './DiffPanel.vue'
import { computeSizeDiff } from '../pattern/check'

const diffBadge = computed(() => computeSizeDiff(store.dataset[store.activeSize]).pointChanges.length)

const tabs = [
  { id: 'check' as const, label: '缝边检查' },
  { id: 'points' as const, label: '定位点' },
  { id: 'trial' as const, label: '插值试算' },
  { id: 'diff' as const, label: '前后对照' },
]

function loadExercise(id: (typeof EXERCISES)[number]['id'], focus: boolean): void {
  loadScenario(id, { locate: focus })
}
</script>

<template>
  <aside class="side-panel">
    <!-- 三组本地练习 -->
    <div class="exercise-rail">
      <div class="exercise-rail-title">
        <span>🧵</span> 本地练习（内置样例，无需纸样文件）
      </div>
      <div class="exercise-grid">
        <article
          v-for="ex in EXERCISES"
          :key="ex.id"
          class="ex-card"
          :class="{ active: store.scenario === ex.id }"
          :data-scenario="ex.id"
        >
          <div class="ex-top">
            <span class="ex-index">{{ ex.index }}</span>
            <span class="ex-name">{{ ex.name }}</span>
          </div>
          <p class="ex-cond">{{ ex.desc }}</p>
          <button class="ex-load" @click="loadExercise(ex.id, ex.focusKey != null)">
            {{ store.scenario === ex.id ? '重新载入' : '载入练习' }}
          </button>
          <button
            v-if="ex.focusKey"
            class="ex-locate"
            @click="loadExercise(ex.id, true)"
          >
            📍 载入并定位错位
          </button>
        </article>
      </div>
    </div>

    <!-- 标签页 -->
    <nav class="tab-bar">
      <button
        v-for="t in tabs"
        :key="t.id"
        :class="{ active: store.rightTab === t.id }"
        @click="store.rightTab = t.id"
      >
        {{ t.label }}
        <span v-if="t.id === 'diff' && diffBadge > 0" class="tab-badge">{{ diffBadge }}</span>
      </button>
    </nav>

    <div class="tab-body">
      <SeamCheckPanel v-if="store.rightTab === 'check'" />
      <PointEditorPanel v-else-if="store.rightTab === 'points'" />
      <TrialPanel v-else-if="store.rightTab === 'trial'" />
      <DiffPanel v-else-if="store.rightTab === 'diff'" />
    </div>
  </aside>
</template>

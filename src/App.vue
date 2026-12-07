<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { EXERCISES } from './chem/exercises'
import { computeTally } from './chem/tally'
import { loadAutosave, saveAutosave } from './store/persistence'
import { useStore } from './store/useStore'
import BalanceStatus from './components/BalanceStatus.vue'
import EquationEditor from './components/EquationEditor.vue'
import TallyPanel from './components/TallyPanel.vue'
import TeacherPanel from './components/TeacherPanel.vue'
import Toolbar from './components/Toolbar.vue'

const store = useStore()
const equation = computed(() => store.state.equation)
const tally = computed(() => computeTally(equation.value))
const preset = computed(() => EXERCISES.find((e) => e.id === store.state.exerciseId))

function onKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    if (event.shiftKey) store.redo()
    else store.undo()
  }
}

let autosaveTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => store.state,
  () => {
    if (autosaveTimer) clearTimeout(autosaveTimer)
    autosaveTimer = setTimeout(() => {
      saveAutosave(store.state.equation, store.state.selectedElement)
    }, 400)
  },
  { deep: true },
)

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  const saved = loadAutosave()
  if (saved) {
    store.restoreFromEquation(saved.equation, saved.equation.id)
    if (saved.selectedElement) store.selectElement(saved.selectedElement)
  }
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  if (autosaveTimer) clearTimeout(autosaveTimer)
})
</script>

<template>
  <header class="app-header">
    <h1>化学方程式配平练习</h1>
    <p class="muted">
      每次只改一个系数，右边观察哪种元素的两边原子数一起变化；系数与分子式下标互不影响。
    </p>
  </header>

  <Toolbar />

  <div v-if="preset" class="exercise-desc panel">
    <strong>{{ preset.title }}</strong>
    <span class="muted">：{{ preset.description }}</span>
    <span class="tag tag-lock range-tag">系数范围 1～{{ equation.maxCoefficient }}</span>
  </div>

  <BalanceStatus
    :equation="equation"
    :fully-balanced="tally.fullyBalanced"
    :has-incomplete="tally.hasIncomplete"
  />

  <div class="main-grid">
    <div class="left-pane">
      <EquationEditor />
    </div>
    <div class="right-pane">
      <TallyPanel :tally="tally" />
    </div>
  </div>

  <TeacherPanel />

  <footer class="muted app-footer">
    数据仅保存在本机：可通过“保存题目 / 保存解题过程”下载 JSON 课件，换电脑用“打开文件”继续。
  </footer>
</template>

<style scoped>
.app-header {
  margin-bottom: 16px;
}

.exercise-desc {
  margin: 14px 0;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.range-tag {
  margin-left: auto;
}

.main-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 16px;
  margin: 16px 0;
  align-items: start;
}

.app-footer {
  margin-top: 20px;
  font-size: 12.5px;
  text-align: center;
}

@media (max-width: 980px) {
  .main-grid {
    grid-template-columns: 1fr;
  }
}
</style>

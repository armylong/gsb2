<script setup lang="ts">
import { store, loadExercise, mergeSelected, confirmIndependent, undo, addLateReports, dismissNotices } from './store'
import { exercises } from './data/exercises'
import ZoneMap from './components/ZoneMap.vue'
import Timeline from './components/Timeline.vue'
import RecordList from './components/RecordList.vue'
import SuggestionPanel from './components/SuggestionPanel.vue'
import StatsPanel from './components/StatsPanel.vue'
import ConflictModal from './components/ConflictModal.vue'

function merge() {
  mergeSelected()
}

function markSelectedIndependent() {
  if (store.selectedIds.length !== 2) return
  const [a, b] = store.selectedIds
  confirmIndependent(a, b)
  store.selectedIds = []
}
</script>

<template>
  <div class="app">
    <header>
      <h1>观鸟记录去重复核练习</h1>
      <div class="ex-switch">
        <button
          v-for="e in exercises" :key="e.id"
          :class="{ active: store.exercise.id === e.id }"
          @click="loadExercise(e.id)"
        >{{ e.title }}</button>
      </div>
    </header>

    <p class="brief">{{ store.exercise.brief }}</p>

    <div v-if="store.notices.length" class="notices">
      <div class="n-head">
        <strong>重跑建议后的变化</strong>
        <button @click="dismissNotices">知道了</button>
      </div>
      <p v-for="(n, i) in store.notices" :key="i">{{ n }}</p>
    </div>

    <div class="toolbar">
      <button :disabled="store.selectedIds.length < 2" @click="merge">
        把选中的 {{ store.selectedIds.length }} 条归为一群
      </button>
      <button :disabled="store.selectedIds.length !== 2" @click="markSelectedIndependent">
        确认选中的两条相互独立
      </button>
      <button :disabled="store.undoStack.length === 0" @click="undo">
        撤回上一步（含拆群恢复）
      </button>
      <button
        v-if="store.exercise.lateRecords?.length"
        :disabled="store.lateAdded"
        class="late"
        @click="addLateReports"
      >补报到达（{{ store.exercise.lateRecords.map((r) => r.id).join('、') }}）并重跑建议</button>
    </div>

    <div class="grid">
      <div class="col">
        <ZoneMap />
        <Timeline />
      </div>
      <div class="col">
        <RecordList />
        <SuggestionPanel />
        <StatsPanel />
      </div>
    </div>

    <ConflictModal />
  </div>
</template>

<style>
body { margin: 0; font-family: -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif; background: #f3f4f6; color: #111827; }
.app { max-width: 1440px; margin: 0 auto; padding: 16px 20px 40px; }
header { display: flex; align-items: baseline; gap: 16px; flex-wrap: wrap; }
h1 { font-size: 20px; margin: 8px 0; }
.ex-switch button { border: 1px solid #d1d5db; background: #fff; border-radius: 6px; padding: 5px 12px; margin-right: 8px; cursor: pointer; font-size: 13px; }
.ex-switch button.active { background: #2563eb; color: #fff; border-color: #2563eb; }
.brief { font-size: 13px; color: #4b5563; max-width: 900px; }
.notices { background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 10px 14px; margin-bottom: 12px; font-size: 13px; }
.notices p { margin: 4px 0; }
.n-head { display: flex; justify-content: space-between; align-items: center; }
.n-head button { border: 1px solid #d1d5db; background: #fff; border-radius: 4px; padding: 2px 10px; cursor: pointer; font-size: 12px; }
.toolbar { display: flex; gap: 8px; margin: 10px 0 14px; flex-wrap: wrap; }
.toolbar button { border: 1px solid #d1d5db; background: #fff; border-radius: 6px; padding: 7px 14px; cursor: pointer; font-size: 13px; }
.toolbar button:disabled { opacity: 0.45; cursor: not-allowed; }
.toolbar .late { background: #d97706; border-color: #d97706; color: #fff; }
.grid { display: grid; grid-template-columns: minmax(480px, 5fr) minmax(420px, 4fr); gap: 14px; align-items: start; }
.col { display: flex; flex-direction: column; gap: 14px; }
@media (max-width: 1100px) { .grid { grid-template-columns: 1fr; } }
</style>

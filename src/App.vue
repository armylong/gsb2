<script setup lang="ts">
import { onMounted, onUnmounted, provide } from 'vue'
import { useStore } from './composables/useStore'
import { STORE_KEY } from './injection'
import AppHeader from './components/AppHeader.vue'
import ChartGrid from './components/ChartGrid.vue'
import RowReader from './components/RowReader.vue'
import TrialPanel from './components/TrialPanel.vue'
import ProgressPanel from './components/ProgressPanel.vue'
import PrintSheet from './components/PrintSheet.vue'

const store = useStore()
provide(STORE_KEY, store)

function onKey(e: KeyboardEvent): void {
  const target = e.target as HTMLElement | null
  if (target && ['SELECT', 'INPUT', 'TEXTAREA'].includes(target.tagName)) return
  if (e.key === 'ArrowRight') store.stepCell(1)
  else if (e.key === 'ArrowLeft') store.stepCell(-1)
  else if (e.key === 'ArrowDown') store.stepRow(1)
  else if (e.key === 'ArrowUp') store.stepRow(-1)
}

onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <AppHeader />
  <div class="layout">
    <main class="no-print">
      <ChartGrid />
    </main>
    <aside class="side no-print">
      <RowReader />
      <ProgressPanel />
      <TrialPanel />
    </aside>
    <PrintSheet />
  </div>
</template>

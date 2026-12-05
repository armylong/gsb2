<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import TopBar from './components/TopBar.vue'
import TocTree from './components/TocTree.vue'
import PublishOrder from './components/PublishOrder.vue'
import CompareDrawer from './components/CompareDrawer.vue'
import PracticeBar from './components/PracticeBar.vue'
import PracticeCenter from './components/PracticeCenter.vue'
import HelpDialog from './components/HelpDialog.vue'
import ToastStack from './components/ToastStack.vue'
import { closeCompare, redo, saveActive, store, undo } from './store/doc'

function onGlobalKeydown(e: KeyboardEvent): void {
  const mod = e.metaKey || e.ctrlKey
  const key = e.key.toLowerCase()

  if (mod && key === 'z') {
    e.preventDefault()
    if (e.shiftKey) redo()
    else undo()
    return
  }
  if (mod && key === 'y') {
    e.preventDefault()
    redo()
    return
  }
  if (mod && key === 's') {
    e.preventDefault()
    saveActive()
    return
  }
  if (e.key === 'Escape') {
    if (store.helpOpen) store.helpOpen = false
    else if (store.practiceCenterOpen) store.practiceCenterOpen = false
    else if (store.compareOpen) closeCompare()
  }
}

onMounted(() => window.addEventListener('keydown', onGlobalKeydown))
onUnmounted(() => window.removeEventListener('keydown', onGlobalKeydown))
</script>

<template>
  <div class="app-shell">
    <TopBar />
    <PracticeBar />

    <main class="workspace">
      <section class="pane pane--toc">
        <TocTree />
      </section>
      <section class="pane pane--preview">
        <PublishOrder />
      </section>
    </main>

    <CompareDrawer />
    <PracticeCenter />
    <HelpDialog />
    <ToastStack />
  </div>
</template>

<style scoped>
.app-shell {
  height: 100vh;
  height: 100dvh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background:
    radial-gradient(1200px 500px at 85% -10%, rgba(31, 95, 168, 0.08), transparent 60%),
    radial-gradient(900px 420px at -10% 0%, rgba(217, 119, 6, 0.07), transparent 55%),
    var(--bg);
}

.workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(380px, 450px) minmax(0, 1fr);
  gap: 16px;
  padding: 14px 16px 16px;
}

.pane {
  min-height: 0;
  min-width: 0;
}

@media (max-width: 980px) {
  .app-shell {
    height: auto;
    min-height: 100dvh;
    overflow: visible;
  }

  .workspace {
    grid-template-columns: 1fr;
    overflow: visible;
  }

  .pane {
    height: 70vh;
  }
}
</style>

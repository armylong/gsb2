<script setup lang="ts">
import TopBar from './components/TopBar.vue'
import ToastStack from './components/ToastStack.vue'
import BoardView from './components/BoardView.vue'
import InspectorPanel from './components/InspectorPanel.vue'
import BatchDrawer from './components/BatchDrawer.vue'
import CompareView from './components/CompareView.vue'
import WiringSheet from './components/WiringSheet.vue'
import { store } from './stores/arrange'
</script>

<template>
  <TopBar />
  <main class="app-main">
    <div v-if="store.state.view === 'board'" class="board-layout">
      <BoardView />
      <InspectorPanel />
    </div>
    <CompareView v-else-if="store.state.view === 'compare'" />
    <WiringSheet v-else />
  </main>
  <BatchDrawer />
  <ToastStack />
</template>

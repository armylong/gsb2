<script setup lang="ts">
import LabToolbar from './components/LabToolbar.vue'
import LabStage from './components/LabStage.vue'
import LabConsole from './components/LabConsole.vue'
</script>

<template>
  <div class="app-shell">
    <LabToolbar />
    <div class="workspace">
      <main class="stage-area" aria-label="设备模拟舞台">
        <LabStage />
      </main>
      <LabConsole />
    </div>
  </div>
</template>

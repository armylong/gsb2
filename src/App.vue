<script setup lang="ts">
import { onMounted } from 'vue'
import { useDrillStore } from './stores/drill'
import { SLOT_ORDER } from './constants'
import SimControlPanel from './components/SimControlPanel.vue'
import SlotSection from './components/SlotSection.vue'
import AuditLog from './components/AuditLog.vue'
import Checklist from './components/Checklist.vue'
import PendingPanel from './components/PendingPanel.vue'
import HistoryPanel from './components/HistoryPanel.vue'

const store = useDrillStore()

onMounted(() => {
  store.load()
})
</script>

<template>
  <header class="spread" style="margin-bottom: 16px">
    <div>
      <h1>投稿附件传送演练场</h1>
      <p class="muted" style="margin: 4px 0 0">
        本地模拟:页面造图与说明 · 分片传送 · 失败/回执丢失 · 两篇稿件清单互不干扰
      </p>
    </div>
    <button class="danger tiny" @click="store.resetAll()">重置整个演练</button>
  </header>

  <div class="tabs" style="margin-bottom: 16px">
    <button
      v-for="ms in store.manuscripts"
      :key="ms.id"
      :class="{ active: ms.id === store.activeManuscriptId }"
      @click="store.switchManuscript(ms.id)"
    >
      {{ ms.title }}
    </button>
  </div>

  <div class="grid two">
    <div class="grid" style="gap: 16px; min-width: 0">
      <div class="panel">
        <div class="section-title">
          <h2>{{ store.activeManuscript.title }}</h2>
          <span class="muted">封面 / 正文配图 / 出处说明,容量各不同</span>
        </div>
        <div class="grid" style="gap: 14px">
          <SlotSection
            v-for="slot in SLOT_ORDER"
            :key="slot"
            :slot="slot"
            :manuscript-id="store.activeManuscript.id"
          />
        </div>
      </div>

      <Checklist />
    </div>

    <div class="grid" style="gap: 16px; min-width: 0">
      <SimControlPanel />
      <PendingPanel />
      <HistoryPanel />
      <AuditLog />
    </div>
  </div>
</template>

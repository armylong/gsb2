<script setup lang="ts">
import { store } from '../stores/arrange'
import AppIcon from './AppIcon.vue'
</script>

<template>
  <div v-if="store.state.selection.length > 0" class="batch-bar" role="region" aria-label="批量试排操作条">
    <AppIcon name="layers" :size="19" style="color: var(--amber)" />
    <div>
      <div class="bb-count">已选 <b>{{ store.state.selection.length }}</b> 个灯组</div>
      <div class="bb-hint">锁定组自动跳过；试排结果里可逐组决定哪些改动生效</div>
    </div>
    <div class="spacer" />
    <button class="btn btn-ghost btn-sm" @click="store.selectAll()">
      <AppIcon name="check" :size="14" />全选全部
    </button>
    <button class="btn btn-ghost btn-sm" @click="store.clearSelection()">清空</button>
    <button class="btn btn-primary" @click="store.runBatch()">
      <AppIcon name="layers" :size="15" />批量试排
    </button>
  </div>
</template>

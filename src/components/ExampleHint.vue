<script setup lang="ts">
import { store } from '../stores/arrange'
import { SEED_HIGHLIGHTS } from '../data/seed'
import AppIcon from './AppIcon.vue'

function locate(zoneId: string, from: number): void {
  store.locateNumber(zoneId, from)
  const id = store.state.lookupResultId
  if (id) {
    window.setTimeout(() => {
      document.getElementById(`group-row-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 80)
  }
}
</script>

<template>
  <section v-if="store.state.hintVisible" class="hint-banner">
    <div class="hint-ico">
      <AppIcon name="spark" :size="17" />
    </div>
    <div style="min-width: 0; flex: 1">
      <h3>内置示例已埋好三个关键场景，可直接试手</h3>
      <p>所有试算都在草稿/提案层完成，提交前主表始终显示已保存的安排；不同分区允许同号。</p>
      <div class="hint-items">
        <span v-for="h in SEED_HIGHLIGHTS" :key="h.title" class="hint-chip">
          <AppIcon :name="h.kind === 'locked' ? 'lock' : h.kind === 'widened' ? 'layers' : 'check'" :size="13" />
          <b>{{ h.title }}</b>
          <button type="button" @click="locate(h.zoneId, h.from)">定位 →</button>
        </span>
      </div>
    </div>
    <button class="btn btn-ghost btn-icon hint-close" title="关闭提示" @click="store.dismissHint()">
      <AppIcon name="close" :size="15" />
    </button>
  </section>
</template>

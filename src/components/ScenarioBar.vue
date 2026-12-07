<script setup lang="ts">
import { computed } from 'vue'
import { state, markNow, dropFrames, startSource, pauseSource, stopSource, clips } from '../core/state'

function markShortHead(): void {
  // Restart the clock so the ring cannot yet hold the full pre-roll, then mark.
  startSource()
  setTimeout(() => markNow(), 350)
}

function markAcrossGap(): void {
  if (state.paused) pauseSource()
  dropFrames(3)
  setTimeout(() => markNow(), 700)
}

function markOverlap(): void {
  markNow()
  setTimeout(() => markNow(), 140)
  setTimeout(() => markNow(), 260)
}

function stopWhileCollecting(): void {
  markNow()
  setTimeout(() => {
    stopSource()
  }, 350)
}

const collectingCount = computed(() => {
  void state.tick
  return clips.collecting().length
})
</script>

<template>
  <section class="card scenario">
    <div class="card-title">
      <h2>试片操作</h2>
      <span class="hint">一键复现边界情况</span>
    </div>
    <div class="row">
      <button class="sm" @click="markShortHead" :disabled="state.sourceStopped">开头不足时打点</button>
      <button class="sm" :disabled="state.sourceStopped || state.paused" @click="markAcrossGap">窗内间隔后打点</button>
      <button class="sm" :disabled="state.sourceStopped" @click="markOverlap">连续重叠打点 ×3</button>
      <button class="sm" :disabled="state.sourceStopped" @click="stopWhileCollecting">收集中途停源</button>
      <span class="spacer" />
      <span class="tiny muted">收集中 {{ collectingCount }} 份</span>
    </div>
    <div class="tips tiny muted">
      <span>「开头不足时打点」会重置源后立刻打点，片段开头会显示实际缺了多少。</span>
      <span>「重叠打点」三份片段共享同一段时间；删除其中一份，另两份的起止与完成状态不受影响。</span>
    </div>
  </section>
</template>

<style scoped>
.scenario .row { gap: 6px; }
.spacer { flex: 1; }
.tips { display: flex; flex-direction: column; gap: 2px; margin-top: 8px; }
</style>

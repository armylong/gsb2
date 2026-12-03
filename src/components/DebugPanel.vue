<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { DebugEvent, Snapshot } from '../gesture/engine'

const props = defineProps<{
  snap: Snapshot
  log: DebugEvent[]
  tick: number
}>()

// log 是引擎里的原生数组, 靠 tick 触发重取
const shown = computed(() => {
  void props.tick
  return props.log
})

const logEl = ref<HTMLElement | null>(null)
watch(
  () => props.tick,
  async () => {
    await nextTick()
    if (logEl.value) logEl.value.scrollTop = logEl.value.scrollHeight
  },
)

const KIND_COLOR: Record<string, string> = {
  down: '#8b93a3',
  up: '#8b93a3',
  owner: '#a78bfa',
  lock: '#5b9bd5',
  handoff: '#e06c4f',
  pinch: '#3fa37c',
  pan: '#3fa37c',
  snap: '#5b9bd5',
  tap: '#b8860b',
  click: '#2e8b57',
  'tap-blocked': '#d33',
  cancel: '#d33',
  reset: '#999',
  'reset-all': '#999',
  ignore: '#c90',
  wheel: '#777',
  end: '#666',
}
</script>

<template>
  <section class="panel debug">
    <h2>调试视图</h2>
    <div class="state">
      <div><b>插图</b><span>{{ snap.scale.toFixed(2) }}x · tx {{ snap.tx }} · ty {{ snap.ty }}</span></div>
      <div><b>图片条</b><span>第 {{ snap.stripIndex + 1 }} 张 · offset {{ snap.stripOffset }}</span></div>
      <div><b>页面</b><span>scroll {{ snap.pageScroll }} / {{ snap.pageMax }}</span></div>
      <div>
        <b>归属</b>
        <span>
          {{ snap.owner }} · 方向锁 {{ snap.dirLock ?? '-' }} · 触点 {{ snap.activePointers }}
          <em v-if="snap.pinching">缩放中</em>
        </span>
      </div>
      <div><b>路径</b><span class="path">{{ snap.regionPath.length ? snap.regionPath.join(' → ') : '-' }}</span></div>
    </div>
    <div class="log" ref="logEl">
      <div v-for="e in shown" :key="e.seq" class="row">
        <span class="seq">{{ e.seq }}</span>
        <span class="kind" :style="{ color: KIND_COLOR[e.kind] ?? '#888' }">{{ e.kind }}</span>
        <span class="detail">{{ e.detail }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.panel {
  background: #26292f;
  border: 1px solid #3a3e46;
  border-radius: 12px;
  padding: 14px 16px;
}
h2 {
  margin: 0 0 10px;
  font-size: 14px;
  color: #cfd4dc;
}
.state {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  margin-bottom: 10px;
}
.state > div {
  display: flex;
  gap: 8px;
}
.state b {
  flex: 0 0 52px;
  color: #8b93a3;
  font-weight: 600;
}
.state em {
  color: #3fa37c;
  font-style: normal;
  margin-left: 6px;
}
.path {
  color: #e0a34f;
}
.log {
  height: 220px;
  overflow-y: auto;
  background: #1b1d21;
  border-radius: 8px;
  padding: 6px 8px;
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.row {
  display: flex;
  gap: 8px;
  line-height: 1.7;
  white-space: nowrap;
}
.seq {
  color: #555;
  flex: 0 0 30px;
  text-align: right;
}
.kind {
  flex: 0 0 74px;
  font-weight: 600;
}
.detail {
  color: #b9bec8;
}
</style>

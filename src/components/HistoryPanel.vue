<script setup lang="ts">
import { computed } from 'vue'
import { state, undo, redo, resetCurrentScenario } from '../store/workspace'
import { formatClock } from '../engine/time'

const historyDesc = computed(() => [...state.history].reverse())
const canUndo = computed(() => state.history.length > 0)
const canRedo = computed(() => state.future.length > 0)

function onReset() {
  if (window.confirm('恢复当前样例的初始数据？\n所有补录、时间更正、同时刻排序都会清空，操作历史也会重置。')) {
    resetCurrentScenario()
  }
}
</script>

<template>
  <section class="panel">
    <div class="panel-head">
      <div class="panel-title">↩️ 操作历史与撤销</div>
      <div class="spacer" />
      <button class="btn btn-sm" :disabled="!canUndo" @click="undo()">撤销上一步</button>
      <button class="btn btn-sm" :disabled="!canRedo" @click="redo()">重做</button>
    </div>
    <div class="hist-list">
      <div v-if="historyDesc.length === 0" class="hist-empty">
        还没有修改。<br />补录下车、更正刷卡时间、调整同时刻顺序后，每一步都会记录在这里，可撤销并恢复原先的收费明细。
      </div>
      <div v-for="(snap, i) in historyDesc" :key="snap.at + '-' + i" class="hist-item">
        <span class="hi-dot" />
        <div style="min-width:0">
          <div>{{ snap.label }}</div>
          <div class="hi-time">{{ new Date(snap.at).toLocaleString('zh-CN', { hour12: false }) }}</div>
        </div>
      </div>
    </div>
    <div style="padding: 0 16px 16px">
      <button class="btn btn-danger-ghost btn-sm" @click="onReset">↺ 恢复当前样例初始数据</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { store, derived, splitGroup, exportReview } from '../store'
import { groupColor } from '../groupColors'

function focusRecords(ids: string[]) {
  store.statFocusIds = ids
}
function clearFocus() {
  store.statFocusIds = []
}

function doExport() {
  const text = exportReview()
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `复核结果-${store.exercise.id}.json`
  a.click()
  URL.revokeObjectURL(url)
}
</script>

<template>
  <div class="panel">
    <h3>核对结果</h3>
    <div class="totals" @mouseleave="clearFocus">
      <div class="big">
        已确认鸟群：<strong>{{ derived.stats.value.confirmedCount }}</strong> 群，
        合计约 <strong>{{ derived.stats.value.totalMin }}–{{ derived.stats.value.totalMax }}</strong> 只
      </div>
      <p class="note">同一群内的重复报告只取可解释范围（交集或包络），不做相加。</p>
    </div>

    <div
      v-for="s in derived.stats.value.sizes" :key="s.groupId"
      class="grp"
      @mouseenter="focusRecords(s.recordIds)"
      @click="focusRecords(s.recordIds)"
    >
      <span class="chip" :style="{ background: groupColor(s.groupId) }">{{ s.groupId }}</span>
      <span class="members">{{ s.recordIds.join('、') }}</span>
      <span class="range">{{ s.min }}–{{ s.max }} 只</span>
      <span class="method">{{ s.note }}</span>
      <button class="mini" @click.stop="splitGroup(s.groupId)">拆开</button>
    </div>

    <div v-if="derived.stats.value.unresolvedIds.length" class="unresolved">
      <h4>还不确定的报告（{{ derived.stats.value.unresolvedIds.length }} 条）</h4>
      <span
        v-for="id in derived.stats.value.unresolvedIds" :key="id"
        class="u-chip"
        @mouseenter="focusRecords([id])"
        @mouseleave="clearFocus"
      >{{ id }}</span>
    </div>

    <button class="export" @click="doExport">导出复核结果（含原记录编号）</button>
  </div>
</template>

<style scoped>
.panel { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 12px; }
h3 { margin: 0 0 8px; font-size: 14px; }
h4 { margin: 10px 0 6px; font-size: 13px; color: #374151; }
.big { font-size: 14px; }
.note { margin: 4px 0 0; font-size: 12px; color: #6b7280; }
.grp { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 6px 4px; border-bottom: 1px solid #f3f4f6; cursor: pointer; font-size: 13px; }
.grp:hover { background: #f9fafb; }
.chip { color: #fff; border-radius: 4px; padding: 1px 8px; font-size: 12px; }
.members { font-weight: 600; }
.range { font-variant-numeric: tabular-nums; }
.method { color: #6b7280; font-size: 12px; }
.mini { margin-left: auto; font-size: 12px; border: 1px solid #d1d5db; background: #fff; border-radius: 4px; padding: 1px 8px; cursor: pointer; }
.u-chip { display: inline-block; background: #f3f4f6; border-radius: 4px; padding: 2px 8px; margin: 0 6px 4px 0; cursor: pointer; font-size: 13px; }
.u-chip:hover { background: #e0e7ff; }
.export { margin-top: 12px; background: #111827; color: #fff; border: none; border-radius: 6px; padding: 7px 14px; cursor: pointer; font-size: 13px; }
</style>

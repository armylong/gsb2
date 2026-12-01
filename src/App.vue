<script setup lang="ts">
import { computed } from 'vue'
import ClockStrip from './components/ClockStrip.vue'
import EventLogPanel from './components/EventLogPanel.vue'
import TimelineView from './components/TimelineView.vue'
import InspectorPanel from './components/InspectorPanel.vue'
import PairingTable from './components/PairingTable.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import { exportJsonReport, exportPairCsv } from './lib/report'
import {
  invalidEvents,
  resetAll,
  selectEvent,
  staleConfirmRows,
  staleDecisions,
  state,
  unresolvedAmbiguous,
  showToast,
} from './store'

const displayOptions = [
  { id: 'UTC', label: '统一时间 UTC' },
  { id: 'A', label: '甲站钟' },
  { id: 'B', label: '乙站钟' },
] as const

const staleTotal = computed(() => staleConfirmRows.value.length + staleDecisions.value.length)
const pendingAmbiguous = computed(() => unresolvedAmbiguous.value.length)
const pendingInvalid = computed(() => invalidEvents.value.filter((e) => state.decisions[e.id]?.type !== 'correct').length)

function scrollToId(id: string): void {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function reviewStalePairs(): void {
  state.pairFilter = 'stale'
  scrollToId('pairing-card')
}

function reviewStaleDecisions(): void {
  const first = staleDecisions.value[0]
  if (first) selectEvent(first.eventId)
  scrollToId('inspector-card')
}

function handlePendingAmbiguous(): void {
  const first = unresolvedAmbiguous.value[0]
  if (first) selectEvent(first.id)
  scrollToId('inspector-card')
}

function handlePendingInvalid(): void {
  const first = invalidEvents.value.find((e) => state.decisions[e.id]?.type !== 'correct')
  if (first) selectEvent(first.id)
  scrollToId('inspector-card')
}

function onExportJson(): void {
  exportJsonReport()
  showToast('已导出 JSON 完整核对报告（含原始记录与人工选择）')
}

function onExportCsv(): void {
  exportPairCsv()
  showToast('已导出 CSV 配对核对表')
}

function onReset(): void {
  if (window.confirm('确定清空全部人工选定、补正与配对确认，并恢复内置样例吗？')) {
    resetAll()
  }
}
</script>

<template>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3.5 2" />
            <path d="M3 12h2M19 12h2" opacity="0.5" />
          </svg>
        </span>
        <div>
          <div class="brand-title">换钟时刻核对台</div>
          <div class="brand-sub">两份假观测日志 · 当地钟面 × 统一时间 · Vue 3 + TypeScript</div>
        </div>
      </div>

      <span class="topbar-spacer" />

      <div class="tool-group">
        <div class="seg" role="group" aria-label="时间线与时钟的显示时区">
          <button
            v-for="o in displayOptions"
            :key="o.id"
            :class="{ active: state.settings.displayZone === o.id }"
            @click="state.settings.displayZone = o.id"
          >
            {{ o.label }}
          </button>
        </div>
        <button class="btn" @click="state.settingsOpen = true">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          时区/容差
        </button>
        <button class="btn" @click="onExportCsv">导出 CSV</button>
        <button class="btn btn-primary" @click="onExportJson">导出核对结果 JSON</button>
        <button class="btn btn-ghost" title="清空人工选择并恢复样例" @click="onReset">重置</button>
      </div>
    </div>
  </header>

  <main class="page">
    <div class="banner-stack">
      <div v-if="staleTotal > 0" class="banner banner-critical" role="alert">
        <span class="banner-icon">⚠</span>
        <span>
          <b>时区设置变更后有 {{ staleTotal }} 项旧结论需要重新核对</b>：
          {{ staleConfirmRows.length }} 条已确认配对、{{ staleDecisions.length }} 项人工选择已按旧时区解释作出，
          其候选时刻或容差有效性可能已变化，系统已将它们标记为失效，不会计入有效结论。
        </span>
        <span class="spacer" />
        <button v-if="staleConfirmRows.length" class="btn btn-sm" @click="reviewStalePairs">查看失效配对</button>
        <button v-if="staleDecisions.length" class="btn btn-sm" @click="reviewStaleDecisions">查看失效选择</button>
      </div>

      <div v-if="pendingAmbiguous > 0 || pendingInvalid > 0" class="banner banner-warn" role="status">
        <span class="banner-icon">⧖</span>
        <span>
          <b>样例中还有待人工处理的换钟记录：</b>
          <template v-if="pendingAmbiguous > 0">{{ pendingAmbiguous }} 条重复钟点尚未选定候选；</template>
          <template v-if="pendingInvalid > 0">{{ pendingInvalid }} 条无效时间（跳过的一小时）等待补正。</template>
          重复时间的两个候选已同时展示，跳过的时间不会被自动猜测。
        </span>
        <span class="spacer" />
        <button v-if="pendingAmbiguous > 0" class="btn btn-sm" @click="handlePendingAmbiguous">处理重复时间</button>
        <button v-if="pendingInvalid > 0" class="btn btn-sm btn-primary" @click="handlePendingInvalid">补正无效时间</button>
      </div>
    </div>

    <ClockStrip />

    <div class="grid-main">
      <EventLogPanel />
      <TimelineView />
    </div>

    <div class="grid-bottom">
      <InspectorPanel />
      <PairingTable />
    </div>

    <footer class="page-foot">
      <div>
        样例为虚构观测日志：甲站（America/New_York，含 2024-03-10 前拨与 2024-11-03 回拨）钟面抄录，
        乙站（Asia/Shanghai）统一 UTC 电报。时间换算由 Intl IANA 时区数据实时计算，重复钟点枚举两个候选、不存在钟点返回空。
      </div>
      <div style="margin-top: 4px">
        所有人工选择与原始记录均可通过「导出核对结果 JSON」带走；配对表支持 CSV。数据仅保存在本机浏览器 localStorage。
      </div>
    </footer>
  </main>

  <SettingsDialog v-if="state.settingsOpen" />

  <div v-if="state.toast" class="toast" role="status">{{ state.toast }}</div>
</template>

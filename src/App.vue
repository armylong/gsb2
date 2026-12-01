<script setup lang="ts">
import { watch } from 'vue'
import {
  state,
  currentScenario,
  engineResult,
  loadScenario,
  guideStepDone,
  openCreateAlight,
  openEditRecord,
  selectRide,
  focusTargetNow,
  notify
} from './store/workspace'
import { SCENARIOS } from './data/scenarios'
import type { GuideActionType, GuideStep } from './types'
import { exportCsv, exportJson } from './engine/export'
import RecordsPanel from './components/RecordsPanel.vue'
import RidesPanel from './components/RidesPanel.vue'
import ReconcilePanel from './components/ReconcilePanel.vue'
import HistoryPanel from './components/HistoryPanel.vue'
import RecordEditorModal from './components/RecordEditorModal.vue'
import RulesModal from './components/RulesModal.vue'

const scenario = currentScenario

function guideButtonLabel(a: GuideActionType | undefined): string {
  if (!a) return ''
  switch (a.type) {
    case 'add-alight':
      return '去补录下车 →'
    case 'edit-record':
      return '去更正时间 →'
    case 'locate-ride':
      return '查看这笔收费 →'
    case 'locate-record':
      return '定位记录 →'
    case 'scroll-reconcile':
      return '去对账面板 →'
    case 'scroll-records':
      return '查看时间线 →'
  }
}

function handleGuideAction(step: GuideStep) {
  const a = step.action
  if (!a) return
  switch (a.type) {
    case 'add-alight':
      openCreateAlight(a.recordId, a.suggestedTime, a.suggestedStopId)
      break
    case 'edit-record':
      openEditRecord(a.recordId, a.patch)
      break
    case 'locate-ride': {
      const rideId = `RIDE-${a.rideStartRecordId}`
      selectRide(rideId)
      focusTargetNow({ kind: 'ride', id: rideId })
      break
    }
    case 'locate-record':
      state.highlightRecordIds = [a.recordId]
      focusTargetNow({ kind: 'record', id: a.recordId })
      break
    case 'scroll-reconcile':
      focusTargetNow({ kind: 'reconcile' })
      break
    case 'scroll-records':
      focusTargetNow({ kind: 'records' })
      break
  }
}

watch(
  () => state.focusNonce,
  () => {
    const t = state.focusTarget
    if (!t) return
    if (t.kind === 'ride' && t.id) {
      document.getElementById(`ride-${t.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    } else if (t.kind === 'reconcile') {
      document.getElementById('reconcile-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } else if (t.kind === 'records' || t.kind === 'record') {
      document.getElementById('records-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }
)

function onExportCsv() {
  exportCsv(scenario.value, engineResult.value, state.bills)
  notify('已导出逐笔对账 CSV（含条款判定）')
}
function onExportJson() {
  exportJson(scenario.value, engineResult.value, state.bills)
  notify('已导出完整 JSON 工作区')
}
function scrollTop() {
  window.scrollTo({ top: 0, behavior: 'smooth' })
}
</script>

<template>
  <div class="app">
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand" @click="scrollTop">
          <div class="brand-logo">🚌</div>
          <div>
            <h1>公交车费演习室</h1>
            <div class="brand-sub">青岚市交通科普 · 分区计价 / 换乘优惠 / 单日封顶（本地虚构数据）</div>
          </div>
        </div>
        <div class="topbar-actions">
          <button class="btn" @click="state.showRules = true">📖 计费规则</button>
          <button class="btn" @click="onExportJson">导出 JSON</button>
          <button class="btn btn-primary" @click="onExportCsv">⬇ 导出对账 CSV</button>
        </div>
      </div>
    </header>

    <nav class="scenario-tabs" aria-label="样例场景">
      <button
        v-for="s in SCENARIOS"
        :key="s.id"
        class="scenario-tab"
        :class="{ active: state.scenarioId === s.id }"
        @click="loadScenario(s.id)"
      >
        <div class="st-name">
          {{ s.name }}
          <span v-if="s.id === 'dispute'" class="badge badge-red" style="font-size:10px">争议包</span>
        </div>
        <div class="st-tag">{{ s.tagline }}</div>
      </button>
    </nav>

    <main class="page">
      <section class="hero">
        <div class="hero-row">
          <div style="min-width:0">
            <h2>{{ scenario.name }}</h2>
            <div class="tagline">{{ scenario.tagline }}</div>
            <p class="desc">{{ scenario.description }}</p>
            <div class="hero-highlights">
              <span v-for="h in scenario.highlights" :key="h" class="badge badge-blue">✦ {{ h }}</span>
              <span class="badge badge-outline mono">卡号 {{ scenario.cardId }}</span>
            </div>
          </div>
        </div>

        <div class="guide">
          <div
            v-for="step in scenario.guide"
            :key="step.id"
            class="guide-step"
            :class="{ done: guideStepDone(step.doneCheck, step.checkTargetId, step.checkValue) }"
          >
            <div class="gs-title">
              <span
                v-if="guideStepDone(step.doneCheck, step.checkTargetId, step.checkValue)"
                class="step-check"
              >✓</span>
              {{ step.title }}
            </div>
            <div class="gs-detail">{{ step.detail }}</div>
            <div class="gs-foot">
              <button v-if="step.action" class="btn btn-sm btn-primary" @click="handleGuideAction(step)">
                {{ guideButtonLabel(step.action) }}
              </button>
              <span
                v-if="step.doneCheck && guideStepDone(step.doneCheck, step.checkTargetId, step.checkValue)"
                class="badge badge-green"
              >已完成</span>
            </div>
          </div>
        </div>
      </section>

      <div class="workgrid">
        <div class="col col-left">
          <RecordsPanel />
        </div>
        <div class="col col-center">
          <RidesPanel />
        </div>
        <div class="col col-right">
          <ReconcilePanel />
          <HistoryPanel />
        </div>
      </div>

      <footer style="margin-top:26px; color:var(--ink-3); font-size:12.5px; text-align:center; line-height:1.9">
        <p>公交车费演习室 · 面向交通科普活动的本地演示工具 · Vue 3 + TypeScript + Vite</p>
        <p>线路、站点、价格、账单与人物均为虚构；所有计算在浏览器本地完成，不上传任何数据。</p>
      </footer>
    </main>

    <RecordEditorModal v-if="state.editor" />
    <RulesModal v-if="state.showRules" />

    <div v-if="state.toast" class="toast">✅ {{ state.toast }}</div>
  </div>
</template>

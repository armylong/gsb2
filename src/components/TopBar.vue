<script setup lang="ts">
import { MEET, RACES, RAW_SIGNALS } from '../data/meet'
import { store } from '../store/review'
import { buildReconcileCsv, buildReviewCsv, downloadCsv } from '../engine/export'
import Icon from './Icon.vue'

function stamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

function exportReview() {
  const sessions = RACES.map((race) => ({
    race,
    rawSignals: RAW_SIGNALS.filter((s) => s.raceId === race.id),
    data: store.sessions[race.id].data,
  }))
  downloadCsv(`游泳计时复核清单_${stamp()}.csv`, buildReviewCsv(sessions))
  store.toast('已导出复核清单 CSV：每场每道每个节点一行，含采用信号原始号', 'success')
}

function exportReconcile() {
  const sessions = RACES.map((race) => ({
    race,
    rawSignals: RAW_SIGNALS.filter((s) => s.raceId === race.id),
    data: store.sessions[race.id].data,
  }))
  downloadCsv(`原始信号对账明细_${stamp()}.csv`, buildReconcileCsv(sessions))
  store.toast('已导出原始对账明细 CSV：全部原始号、有效泳道与处置状态', 'success')
}

function resetActive() {
  const id = store.activeRaceId.value
  const race = RACES.find((r) => r.id === id)
  if (!window.confirm(`确定重置「${race?.name}」的全部人工操作吗？\n（采用、弃用、补登、改派、确认与操作记录都会清空，恢复初始模拟数据）`)) return
  store.resetRace(id)
}
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <div class="brand-mark">
        <Icon name="signal" :size="22" />
      </div>
      <div>
        <h1>{{ MEET.title }}</h1>
        <div class="sub">{{ MEET.subtitle }} · 操作员 {{ MEET.operator }}</div>
      </div>
    </div>

    <nav class="race-tabs" aria-label="练习赛场次">
      <button
        v-for="race in RACES"
        :key="race.id"
        class="race-tab"
        :class="{ active: store.activeRaceId.value === race.id }"
        @click="store.setRace(race.id)"
      >
        <span class="rt-name">{{ race.name }} · {{ race.distanceM }}m</span>
        <span class="rt-scene">{{ race.scenarioTitle }}</span>
      </button>
    </nav>

    <div class="topbar-actions">
      <button class="btn btn-sm" @click="exportReconcile">
        <Icon name="doc" :size="15" /> 导出原始对账
      </button>
      <button class="btn btn-sm btn-primary" @click="exportReview">
        <Icon name="download" :size="15" /> 导出复核清单
      </button>
      <button class="btn btn-sm" @click="resetActive" title="清空本场全部人工操作，恢复初始数据">
        <Icon name="reset" :size="15" /> 重置本场
      </button>
    </div>
  </header>
</template>

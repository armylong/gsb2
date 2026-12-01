<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { RawRecord } from '../types'
import { state, engineResult, openCreateRecord, openCreateAlight, openEditRecord, selectRide, focusTargetNow, moveTieRecord } from '../store/workspace'
import { compareRecords } from '../engine/engine'
import { getLine, getStop } from '../data/lines'
import { formatClock, formatShort } from '../engine/time'

const flashIds = ref<Set<string>>(new Set())

watch(
  () => state.focusNonce,
  () => {
    if (state.focusTarget?.kind === 'ride' || state.focusTarget?.kind === 'record') {
      flashIds.value = new Set(state.highlightRecordIds)
      setTimeout(() => (flashIds.value = new Set()), 1900)
    }
  }
)

const sortedRecords = computed<RawRecord[]>(() => state.records.slice().sort(compareRecords))

function lineOf(r: RawRecord) {
  return getLine(r.lineId)
}
function stopName(r: RawRecord): string {
  try {
    return getStop(r.lineId, r.stopId).name
  } catch {
    return r.stopId
  }
}
function kindLabel(r: RawRecord): string {
  if (r.kind === 'board') return '上车记录'
  if (r.kind === 'alight') return '下车记录'
  return r.phase === 'in' ? '刷卡 · 上车' : '刷卡 · 下车'
}
function sourceLabel(r: RawRecord): string {
  return r.source === 'vehicle' ? '车载上报' : r.source === 'card' ? '卡机流水' : '人工补录'
}
function phaseDotClass(r: RawRecord): string {
  const pending = engineResult.value.pending.some((p) => p.recordId === r.id)
  if (pending) return 'pending'
  return r.phase === 'in' ? 'in' : 'out'
}
function usageOf(r: RawRecord) {
  return engineResult.value.recordUsage[r.id]
}
function chargeOfRecord(r: RawRecord) {
  const u = usageOf(r)
  if (!u?.rideId) return undefined
  return engineResult.value.charges.find((c) => c.rideId === u.rideId)
}
function pendingOf(r: RawRecord) {
  return engineResult.value.pending.find((p) => p.recordId === r.id)
}
function tieGroupOf(r: RawRecord) {
  return engineResult.value.tieGroups.find((g) => g.time === r.time)
}
function tieIndex(r: RawRecord, groupIds: string[]): number {
  return groupIds.indexOf(r.id)
}

function onCardClick(r: RawRecord) {
  const charge = chargeOfRecord(r)
  if (charge) {
    selectRide(charge.rideId)
    focusTargetNow({ kind: 'ride', id: charge.rideId })
  }
}

function locateRecord(r: RawRecord) {
  selectRide(chargeOfRecord(r)?.rideId ?? null)
  state.highlightRecordIds = [r.id]
  focusTargetNow({ kind: 'record', id: r.id })
}
</script>

<template>
  <section id="records-panel" class="panel section-anchor">
    <div class="panel-head">
      <div>
        <div class="panel-title">🧾 原始记录时间线</div>
        <div class="panel-sub">共 {{ state.records.length }} 条 · 按时间排序，同时刻可手动定先后</div>
      </div>
      <div class="spacer" />
      <button class="btn btn-primary btn-sm" @click="openCreateRecord()">＋ 新增记录</button>
    </div>

    <div class="legend">
      <span><i class="lg-dot" style="background:var(--brand)"></i>上车端</span>
      <span><i class="lg-dot" style="background:var(--teal)"></i>下车端</span>
      <span><i class="lg-dot" style="background:var(--amber)"></i>待配对</span>
      <span style="margin-left:auto">点记录卡片可反查收费区段</span>
    </div>

    <div class="panel-body">
      <div v-for="issue in engineResult.integrity" :key="issue.message" class="issue-banner"
        :class="issue.level === 'error' ? 'red' : issue.level === 'warn' ? 'amber' : 'teal'"
        style="margin: 0 0 10px">
        {{ issue.level === 'ok' ? '✅' : issue.level === 'warn' ? '⚠️' : '⛔' }} {{ issue.message }}
      </div>

      <div v-if="sortedRecords.length === 0" class="empty-state">
        <div class="es-icon">🚏</div>
        <p>当前场景没有记录。</p>
        <p class="small" style="margin-top:6px">点右上角「＋ 新增记录」开始录入一串上车/下车/刷卡记录。</p>
      </div>

      <div class="timeline">
        <div v-for="r in sortedRecords" :key="r.id" class="tl-item">
          <div class="tl-time">
            <div class="t-clock">{{ formatClock(r.time) }}</div>
            <div class="t-date">{{ formatShort(r.time).slice(0, 5) }}</div>
          </div>
          <div class="tl-rail">
            <span class="tl-dot" :class="phaseDotClass(r)" />
            <span class="tl-line" />
          </div>
          <div
            class="tl-card"
            :class="{ 'is-pending': !!pendingOf(r), flash: flashIds.has(r.id) }"
            @click="onCardClick(r)"
          >
            <div class="tl-top">
              <span class="line-chip" :style="{ background: lineOf(r).accent }">{{ lineOf(r).code }}</span>
              <span class="badge badge-gray">{{ kindLabel(r) }}</span>
              <span class="tl-stop">{{ stopName(r) }}</span>
              <span class="tl-actions" @click.stop>
                <button class="btn btn-sm btn-ghost btn-icon" title="编辑/更正这条记录" @click="openEditRecord(r.id)">✏️</button>
              </span>
            </div>
            <div class="tl-meta">
              <span class="badge badge-outline">{{ sourceLabel(r) }}</span>
              <span v-if="lineOf(r).fareMode === 'zone'" class="badge badge-teal">
                {{ getStop(r.lineId, r.stopId).zone }} 区
              </span>
              <template v-if="pendingOf(r)">
                <span class="badge badge-amber">待处理 · {{ pendingOf(r)!.reason }}</span>
                <button
                  v-if="r.phase === 'in' && pendingOf(r)!.reason === 'missing-alight'"
                  class="btn btn-sm btn-teal"
                  @click.stop="openCreateAlight(r.id)"
                >
                  补录下车
                </button>
                <button class="btn btn-sm" @click.stop="openEditRecord(r.id)">更正</button>
              </template>
              <template v-else-if="chargeOfRecord(r)">
                <span class="badge badge-green">已计入 {{ chargeOfRecord(r)!.chargeId }}</span>
                <button class="btn btn-sm btn-ghost" @click.stop="locateRecord(r)">定位</button>
              </template>
            </div>
            <div v-if="r.note" class="tl-note">{{ r.note }}</div>

            <div v-if="tieGroupOf(r)" class="tie-row" @click.stop>
              <span class="tie-label">⏱ 与 {{ tieGroupOf(r)!.recordIds.length }} 条记录同一时刻</span>
              <span class="small muted">
                顺序 {{ tieIndex(r, tieGroupOf(r)!.recordIds) + 1 }}/{{ tieGroupOf(r)!.recordIds.length }}
              </span>
              <span style="flex:1" />
              <button
                class="btn btn-sm"
                :disabled="tieIndex(r, tieGroupOf(r)!.recordIds) <= 0"
                @click="moveTieRecord(r.id, -1)"
              >
                ↑ 提前
              </button>
              <button
                class="btn btn-sm"
                :disabled="tieIndex(r, tieGroupOf(r)!.recordIds) >= tieGroupOf(r)!.recordIds.length - 1"
                @click="moveTieRecord(r.id, 1)"
              >
                ↓ 推后
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

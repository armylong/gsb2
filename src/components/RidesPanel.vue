<script setup lang="ts">
import { computed } from 'vue'
import { state, engineResult, selectRide, focusTargetNow, openCreateRecord } from '../store/workspace'
import { baseFareText, rideDurationText } from '../engine/engine'
import { money, formatShort } from '../engine/time'
import ClauseTraceView from './ClauseTraceView.vue'

const charges = computed(() => engineResult.value.charges)
const pendingCount = computed(() => engineResult.value.pending.length)

function locateRecords(rideId: string, startId: string, endId: string) {
  selectRide(rideId)
  state.highlightRecordIds = [startId, endId]
  focusTargetNow({ kind: 'records' })
  document.getElementById('records-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function locateReconcile(rideId: string) {
  selectRide(rideId)
  focusTargetNow({ kind: 'reconcile', id: rideId })
  document.getElementById('reconcile-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function scrollToRide(rideId: string) {
  selectRide(rideId)
  focusTargetNow({ kind: 'ride', id: rideId })
  document.getElementById(`ride-${rideId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}

defineExpose({ scrollToRide })
</script>

<template>
  <section class="panel" id="rides-panel">
    <div class="panel-head">
      <div>
        <div class="panel-title">🚌 乘车区段与逐笔收费</div>
        <div class="panel-sub">配对出的每一趟车 = 一个区段 + 一笔收费；点收费可反查记录与条款</div>
      </div>
      <div class="spacer" />
    </div>

    <div class="ride-summary">
      <div class="sum-chip">
        <div class="sc-label">已确认行程</div>
        <div class="sc-value">{{ charges.length }} <span style="font-size:12px">程</span></div>
      </div>
      <div class="sum-chip accent">
        <div class="sc-label">已确认应收小计</div>
        <div class="sc-value">¥{{ money(engineResult.totalConfirmed) }}</div>
      </div>
      <div class="sum-chip" :style="pendingCount ? { borderColor: '#f0d9a8', background: '#fffdf6' } : {}">
        <div class="sc-label">待处理记录</div>
        <div class="sc-value" :style="{ color: pendingCount ? 'var(--amber)' : 'var(--ink-3)' }">{{ pendingCount }} 条</div>
      </div>
      <div v-for="day in engineResult.days" :key="day.day" class="sum-chip">
        <div class="sc-label">归账日 {{ day.day }}（封顶 ¥{{ money(day.cap) }}{{ day.capTriggered ? ' · 已触顶' : '' }}）</div>
        <div class="sc-value" style="font-size:16px">¥{{ money(day.totalCharged) }}</div>
      </div>
    </div>

    <div v-if="charges.length === 0" class="empty-state" style="padding-top:10px">
      <div class="es-icon">🗺️</div>
      <p>还没有可计价的完整乘车区段。</p>
      <p class="small" style="margin:6px 0 12px">需要同一卡、同一线路的一条上车端和一条下车端记录。</p>
      <button class="btn btn-primary" @click="openCreateRecord()">＋ 新增记录</button>
    </div>

    <article
      v-for="ride in charges"
      :id="`ride-${ride.rideId}`"
      :key="ride.rideId"
      class="ride-card"
      :class="{ selected: state.selectedRideId === ride.rideId }"
      @click="selectRide(ride.rideId)"
    >
      <div class="ride-head">
        <span class="line-chip" :style="{ background: ride.lineAccent }">{{ ride.lineCode }}</span>
        <span class="ride-seg">{{ ride.segmentLabel }}</span>
        <span class="badge" :class="ride.lineId === 'L101' ? 'badge-teal' : 'badge-blue'">
          {{ ride.lineId === 'L101' ? `分区计价 · 跨${ride.zoneDiff}区` : '固定车费 · 一票制' }}
        </span>
        <span class="badge badge-outline">归账日 {{ ride.day }}</span>
        <span v-if="ride.capAdjustment < 0" class="badge badge-amber">已触单日封顶</span>
        <span class="spacer" />
        <span class="ride-id">{{ ride.chargeId }}</span>
      </div>

      <div class="ride-body">
        <div>
          <div class="ride-times">
            <span class="mono">{{ formatShort(ride.boardTime) }}</span>
            <span class="arrow-flow">
              乘车 {{ rideDurationText(ride) }}<span class="flow-line" />
            </span>
            <span class="mono">{{ formatShort(ride.alightTime) }}</span>
          </div>

          <table class="fare-table">
            <tbody>
              <tr>
                <td class="ft-label">基础票价（{{ ride.lineCode }}路）</td>
                <td class="ft-val">¥{{ money(ride.baseFare) }}</td>
              </tr>
              <tr>
                <td class="ft-label">
                  换乘优惠 T-60
                  <span v-if="ride.transferAnchorRideId" class="muted tiny">
                    （锚点 {{ ride.transferAnchorRideId }}）
                  </span>
                </td>
                <td class="ft-val" :class="ride.transferReduction > 0 ? 'neg' : 'muted'">
                  {{ ride.transferReduction > 0 ? `−¥${money(ride.transferReduction)}` : '未享受' }}
                </td>
              </tr>
              <tr>
                <td class="ft-label">单日封顶 C-DAY 调整</td>
                <td class="ft-val" :class="ride.capAdjustment < 0 ? 'neg' : 'muted'">
                  {{ ride.capAdjustment === 0 ? '无' : `¥${money(ride.capAdjustment)}` }}
                </td>
              </tr>
              <tr class="ft-final">
                <td>本程应收（一笔收费）</td>
                <td class="ft-val">¥{{ money(ride.finalAmount) }}</td>
              </tr>
            </tbody>
          </table>
          <div class="fare-basis">📐 {{ baseFareText(ride) }}</div>
        </div>

        <div class="clauses" @click.stop>
          <ClauseTraceView v-for="c in ride.clauses" :key="c.clauseId + c.outcome" :clause="c" />
        </div>
      </div>

      <div class="ride-foot" @click.stop>
        <span class="charge-id">收费 {{ ride.chargeId }} ← 原记录 {{ ride.startRecordId }} / {{ ride.endRecordId }}</span>
        <span style="flex:1" />
        <button class="btn btn-sm" @click="locateRecords(ride.rideId, ride.startRecordId, ride.endRecordId)">
          🔎 反查原始记录
        </button>
        <button class="btn btn-sm" @click="locateReconcile(ride.rideId)">🧾 在对账中查看</button>
      </div>
    </article>
  </section>
</template>

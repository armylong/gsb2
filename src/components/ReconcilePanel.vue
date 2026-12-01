<script setup lang="ts">
import { computed } from 'vue'
import { state, reconcileResult, selectRide, focusTargetNow } from '../store/workspace'
import { STATUS_META } from '../engine/reconcile'
import { money } from '../engine/time'

const recon = computed(() => reconcileResult.value)

function locateRide(rideId: string) {
  selectRide(rideId)
  focusTargetNow({ kind: 'ride', id: rideId })
  document.getElementById(`ride-${rideId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}
</script>

<template>
  <section id="reconcile-panel" class="panel section-anchor">
    <div class="panel-head">
      <div>
        <div class="panel-title">🧾 争议对账（模拟账单）</div>
        <div class="panel-sub">运营商逐笔扣款 vs 按规则重算的应收；点击行反查区段</div>
      </div>
    </div>

    <div class="recon-totals">
      <div class="rt-box confirmed">
        <div class="rt-l">已确认应收小计（不受待处理影响）</div>
        <div class="rt-v">¥{{ money(recon.confirmedTotal) }}</div>
      </div>
      <div class="rt-box billed">
        <div class="rt-l">模拟账单流水合计（{{ recon.billCount }} 笔）</div>
        <div class="rt-v">¥{{ money(recon.billedTotal) }}</div>
      </div>
    </div>

    <div v-for="g in recon.duplicateRefGroups" :key="g.refRecordId" class="issue-banner red">
      ⛔ <strong>同一原记录被重复扣费：</strong>记录 <span class="mono">{{ g.refRecordId }}</span> 被
      {{ g.billIds.length }} 笔账单引用（{{ g.billIds.map((id, i) => `${id} ¥${money(g.amounts[i])}`).join('；') }}）。
      按规则同一条原记录只能作为一次计费依据，核对时只认一笔。
    </div>

    <div v-if="recon.unmatchedBills.length > 0" class="issue-banner amber">
      ⏳ <strong>{{ recon.unmatchedBills.length }} 笔账单暂时配不上：</strong>
      <ul>
        <li v-for="u in recon.unmatchedBills" :key="u.bill.id">
          <span class="mono">{{ u.bill.id }}</span>（{{ u.bill.txnNo }}，¥{{ money(u.bill.amount) }}，引用
          <span class="mono">{{ u.bill.refRecordId }}</span>）—— {{ u.reason }}
        </li>
      </ul>
    </div>

    <div v-if="recon.rows.length === 0" class="empty-state">
      <div class="es-icon">📭</div>
      <p>当前场景没有已确认行程，暂无对账行。</p>
    </div>

    <div
      v-for="row in recon.rows"
      :key="row.ride.rideId"
      class="recon-row"
      :class="{ selected: state.selectedRideId === row.ride.rideId }"
      @click="locateRide(row.ride.rideId)"
    >
      <div class="rr-top">
        <span class="line-chip" :style="{ background: row.ride.lineAccent, minWidth: '34px' }">{{ row.ride.lineCode }}</span>
        <span class="rr-seg">{{ row.ride.segmentLabel }}</span>
        <span class="badge" :class="STATUS_META[row.status].tone === 'ok' ? 'badge-green' : STATUS_META[row.status].tone === 'bad' ? 'badge-red' : 'badge-amber'">
          {{ STATUS_META[row.status].label }}
        </span>
        <span class="rr-amount" :style="{ color: row.status === 'match' ? 'var(--teal)' : 'var(--brand-dark)' }">
          应收 ¥{{ money(row.ride.finalAmount) }}
        </span>
      </div>

      <div class="rr-bills">
        <div
          v-for="b in row.bills"
          :key="b.id"
          class="bill-chip"
          :class="{ dup: row.duplicateRefs.includes(b.refRecordId ?? '') }"
        >
          <span class="mono">{{ b.txnNo }}</span>
          <span class="muted">{{ b.id }}</span>
          <span v-if="b.refRecordId" class="mono tiny">↳ {{ b.refRecordId }}</span>
          <span v-if="b.memo" class="tiny muted">{{ b.memo }}</span>
          <span class="bc-amt">账单 ¥{{ money(b.amount) }}</span>
        </div>
        <div v-if="row.bills.length === 0" class="bill-chip">
          <span class="muted">该行程没有模拟账单流水</span>
        </div>
      </div>

      <div class="rr-diff" :style="{ color: Math.abs(row.diff) < 0.005 ? 'var(--green)' : row.diff > 0 ? 'var(--red)' : 'var(--amber)' }">
        账单合计 ¥{{ money(row.billedTotal) }} · 差额（账单−应收）
        {{ row.diff > 0 ? '+' : '' }}¥{{ money(row.diff) }} · {{ STATUS_META[row.status].advice }}
        <button class="btn btn-sm btn-ghost" style="margin-left:6px" @click.stop="locateRide(row.ride.rideId)">反查区段 →</button>
      </div>
    </div>

    <div class="panel-body" style="padding-top:0">
      <div class="issue-banner teal" style="margin:0">
        ℹ️ 账单与记录均为活动内置的虚构数据。点右上角「导出对账 CSV」可下载逐笔金额与条款判定；
        完成补录/更正后，本面板会实时重算，历史记录可一键撤销恢复原明细。
      </div>
    </div>
  </section>
</template>

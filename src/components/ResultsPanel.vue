<script setup lang="ts">
import type { Confirmation, Side } from '../domain/types'
import { buildMergedSummary } from '../domain/merge'
import { formatTime, sideLabel } from '../domain/record'
import { sourceStatusText } from '../domain/confirmation'
import { SAMPLE_HINTS } from '../data/fixtures'

const props = defineProps<{
  confirmations: Confirmation[]
  traceRecordId: string | null
  traceIds: string[]
}>()

const emit = defineEmits<{
  (event: 'remove', id: string): void
  (event: 'review', id: string): void
  (event: 'trace', recordId: string): void
}>()

function summary(confirmation: Confirmation) {
  return buildMergedSummary(confirmation)
}

function statusText(confirmation: Confirmation): string {
  return sourceStatusText(confirmation)
}

function isPending(confirmation: Confirmation): boolean {
  const s = summary(confirmation)
  return confirmation.status === 'active' && (s.uncoveredQty > 0 || s.overQty > 0)
}

function canReview(confirmation: Confirmation): boolean {
  // 来源被删的组无法就地重审，只能撤销后重新合并。
  return (
    confirmation.status === 'expired' &&
    Boolean(confirmation.expiry) &&
    !confirmation.expiry!.details.some((detail) => detail.kind === 'deleted')
  )
}

function isTraced(confirmation: Confirmation): boolean {
  if (!props.traceRecordId) return false
  return (
    confirmation.outgoing.record.id === props.traceRecordId ||
    confirmation.incoming.some((source) => source.record.id === props.traceRecordId) ||
    props.traceIds.includes(confirmation.outgoing.record.id) ||
    confirmation.incoming.some((source) => props.traceIds.includes(source.record.id))
  )
}

function sideText(side: Side): string {
  return sideLabel(side)
}

const hints = SAMPLE_HINTS
</script>

<template>
  <section class="results" aria-label="合并结果">
    <header class="panel-head">
      <h2>合并结果</h2>
      <span class="count-pill">{{ confirmations.length }} 组</span>
    </header>

    <p v-if="confirmations.length === 0" class="results-empty">
      还没有确认的合并组。从左列挑一条、右列挑若干条，核对差异后在右侧「合并确认」里提交。
    </p>

    <ul v-else class="result-list">
      <li
        v-for="confirmation in confirmations"
        :key="confirmation.id"
        class="result-item"
        :class="[
          confirmation.status,
          { 'trace-hit': isTraced(confirmation), pending: isPending(confirmation) },
        ]"
        :data-confirmation-id="confirmation.id"
        :data-status="confirmation.status"
      >
        <div class="result-head">
          <strong class="result-name">{{ confirmation.outgoing.record.name }}</strong>
          <span class="result-batch">批次 {{ confirmation.outgoing.record.batch }}</span>
          <span class="result-badge" :class="confirmation.status">
            <template v-if="confirmation.status === 'expired'">过期待重审</template>
            <template v-else-if="summary(confirmation).status === 'exact'">已覆盖</template>
            <template v-else>有差额</template>
          </span>
          <span v-if="confirmation.remaps.length" class="result-badge remap" data-test="remap-badge">
            已重映射
          </span>
        </div>

        <div class="result-qty" :class="summary(confirmation).status" data-test="result-qty">
          <span class="calc">{{ summary(confirmation).recipe }}</span>
          <span>交出 {{ summary(confirmation).outgoingQty }} {{ summary(confirmation).unit }}</span>
          <span v-if="summary(confirmation).uncoveredQty > 0" class="pending-flag" data-test="pending-diff">
            待处理：尚缺 {{ summary(confirmation).uncoveredQty }} {{ summary(confirmation).unit }}
          </span>
          <span v-else-if="summary(confirmation).overQty > 0" class="pending-flag" data-test="pending-diff">
            待处理：多出 {{ summary(confirmation).overQty }} {{ summary(confirmation).unit }}
          </span>
        </div>

        <div class="result-sources" aria-label="原始来源">
          <span class="source-chip out" :data-source-code="confirmation.outgoing.record.code">
            交出 {{ confirmation.outgoing.record.code }} · {{ confirmation.outgoing.record.qty }}
            {{ confirmation.outgoing.record.unit }}
          </span>
          <span
            v-for="source in confirmation.incoming"
            :key="source.record.id"
            class="source-chip in"
            :data-source-code="source.record.code"
          >
            接收 {{ source.record.code }} · {{ source.record.qty }} {{ source.record.unit }}
          </span>
        </div>

        <p v-if="confirmation.status === 'expired'" class="expiry-line" data-test="expiry-line">
          {{ statusText(confirmation) }}
        </p>

        <ul v-if="confirmation.status === 'expired' && confirmation.expiry" class="expiry-details">
          <li v-for="(detail, index) in confirmation.expiry.details" :key="index">
            <strong>{{ sideText(detail.side) }} {{ detail.code }}「{{ detail.name }}」</strong>
            <span v-if="detail.kind === 'deleted'">已从当前清单删除</span>
            <template v-else>
              <span>字段被改：</span>
              <span v-for="change in detail.changes" :key="change.label" class="change-chip">
                {{ change.label }} {{ change.before }} → {{ change.after }}
              </span>
            </template>
          </li>
        </ul>

        <p v-if="confirmation.remaps.length" class="remap-line">
          <span v-for="(remap, index) in confirmation.remaps" :key="index">
            {{ sideText(remap.side) }} 行号 {{ remap.fromCode }} → {{ remap.toCode }}
          </span>
        </p>

        <p class="result-note">
          <span v-if="confirmation.batchAcknowledged" class="note-chip">已确认同名不同批次</span>
          交出 {{ confirmation.outgoing.record.code }} → 接收
          {{ confirmation.incoming.map((s) => s.record.code).join(' + ') }}
        </p>

        <div class="result-actions">
          <button
            v-if="canReview(confirmation)"
            type="button"
            class="small primary"
            :data-test="'review-' + confirmation.id"
            @click="emit('review', confirmation.id)"
          >重审通过</button>
          <button
            type="button"
            class="small ghost"
            :data-test="'remove-' + confirmation.id"
            @click="emit('remove', confirmation.id)"
          >撤销此组</button>
          <button
            type="button"
            class="small ghost"
            :data-test="'trace-' + confirmation.id"
            @click="emit('trace', confirmation.outgoing.record.id)"
          >追溯此组</button>
          <span class="result-time">确认于 {{ formatTime(confirmation.createdAt) }}</span>
        </div>
      </li>
    </ul>

    <footer v-if="confirmations.length === 0" class="sample-hints">
      <h3>示例数据里可以试这几种情况</h3>
      <dl>
        <template v-for="hint in hints" :key="hint.title">
          <dt>{{ hint.title }}</dt>
          <dd>{{ hint.body }}</dd>
        </template>
      </dl>
    </footer>
  </section>
</template>

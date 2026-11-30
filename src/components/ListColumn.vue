<script setup lang="ts">
import type { HandoverRecord, Side } from '../domain/types'
import { categoryShort } from '../domain/types'

const props = defineProps<{
  side: Side
  versionLabel: string
  versionMeta: string
  records: HandoverRecord[]
  allCount: number
  cursorId: string | null
  selectedOutgoingId: string | null
  selectedIncomingIds: string[]
  usedIds: string[]
  active: boolean
  traceIds: string[]
}>()

const emit = defineEmits<{
  (event: 'select', recordId: string): void
  (event: 'focus', side: Side): void
  (event: 'cursor', recordId: string): void
}>()

function isSelected(record: HandoverRecord): boolean {
  return props.side === 'outgoing'
    ? props.selectedOutgoingId === record.id
    : props.selectedIncomingIds.includes(record.id)
}

function isCursor(record: HandoverRecord): boolean {
  return props.cursorId === record.id
}

function used(record: HandoverRecord): boolean {
  return props.usedIds.includes(record.id)
}

function traced(record: HandoverRecord): boolean {
  return props.traceIds.includes(record.id)
}
</script>

<template>
  <section
    class="column"
    :class="[side, { active }]"
    :data-side="side"
    :aria-label="(side === 'outgoing' ? '交出方' : '接收方') + '清单'"
    @click="emit('focus', side)"
  >
    <header class="column-head">
      <div class="column-title">
        <span class="side-badge" :class="side">{{ side === 'outgoing' ? '交出方' : '接收方' }}</span>
        <strong>{{ versionLabel }}</strong>
      </div>
      <p class="column-meta">{{ versionMeta }}</p>
      <div class="column-count">
        当前列 {{ records.length }} 条<template v-if="records.length !== allCount"> / 全部 {{ allCount }} 条</template>
      </div>
    </header>

    <div class="column-scroll" role="listbox" :aria-label="(side === 'outgoing' ? '交出方' : '接收方') + '清单列表'">
      <button
        v-if="records.length === 0"
        class="empty-row"
        type="button"
        disabled
      >该类目下无记录</button>
      <button
        v-for="record in records"
        :key="record.id"
        type="button"
        class="record-row"
        role="option"
        :aria-selected="isSelected(record)"
        :data-record-id="record.id"
        :data-code="record.code"
        :class="{
          selected: isSelected(record),
          cursor: isCursor(record),
          used: used(record),
          traced: traced(record),
        }"
        @click.stop="emit('select', record.id)"
        @focus="emit('cursor', record.id)"
      >
        <span class="row-marker" aria-hidden="true">{{ isSelected(record) ? '✓' : '' }}</span>
        <span class="row-code">{{ record.code }}</span>
        <span class="row-main">
          <span class="row-name">{{ record.name }}</span>
          <span class="row-batch">批次 {{ record.batch }}</span>
        </span>
        <span class="row-qty">{{ record.qty }} {{ record.unit }}</span>
        <span class="row-cat">{{ categoryShort(record.category) }}</span>
        <span v-if="used(record)" class="row-flag">已并入</span>
        <span v-if="traced(record)" class="row-flag trace">追溯</span>
      </button>
    </div>
  </section>
</template>

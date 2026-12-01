<script setup lang="ts">
import { computed } from 'vue'
import { store } from '../store/review'
import type { TxKind, TxRecord } from '../types'
import { laneColor } from '../utils/lane'
import Icon from './Icon.vue'

const props = defineProps<{ raceId: string }>()
const session = store.sessions[props.raceId]

const kindMeta: Record<TxKind, { icon: string; label: string }> = {
  choose: { icon: 'check', label: '采用选择' },
  exclude: { icon: 'ban', label: '弃用/恢复' },
  add: { icon: 'plus', label: '补登' },
  reassign: { icon: 'swap', label: '跨道改派' },
  confirm: { icon: 'check-circle', label: '完赛确认' },
}

const txns = computed<TxRecord[]>(() => [...session.txns].reverse())
</script>

<template>
  <div class="raw-panel" style="flex: 1; min-height: 0; display: flex; flex-direction: column">
    <div class="side-scroll">
      <div v-if="!txns.length" class="empty-state">
        <div class="es-icon"><Icon name="list" :size="30" /></div>
        <p>本场还没有人工操作</p>
        <p>采用候选、补登、改派、确认都会记录在这里</p>
      </div>

      <div v-for="txn in txns" :key="txn.id" class="log-row" :class="{ undone: txn.undone }">
        <div class="log-top">
          <span class="log-kind" :class="txn.kind">
            <Icon :name="kindMeta[txn.kind].icon" :size="13" />
          </span>
          <span class="log-label">{{ txn.label }}</span>
          <span class="log-time">{{ txn.timeLabel }} · {{ txn.id }}</span>
        </div>
        <div class="log-meta">
          <span class="tiny muted">{{ kindMeta[txn.kind].label }}</span>
          <span
            v-for="lane in txn.lanes"
            :key="lane"
            class="log-lane-tag"
            :style="{ color: laneColor(lane), border: `1px solid ${laneColor(lane)}55` }"
          >
            {{ txn.lanes.length > 1 ? `泳道 ${lane}（联动）` : `泳道 ${lane}` }}
          </span>
          <span v-if="txn.undone" class="log-undone-tag">已撤回</span>
          <button
            v-else
            class="btn btn-xs log-undo"
            :title="txn.lanes.length > 1 ? '跨泳道事务：两侧一起撤回' : '撤回这条操作'"
            @click="store.undoTxn(session, txn)"
          >
            <Icon name="undo" :size="12" /> 撤回
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

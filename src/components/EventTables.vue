<script setup lang="ts">
import { computed } from 'vue'
import { state, actions, bundle } from '../store'
import { kindLabel } from '../lib/calibration'
import { formatTime } from '../lib/time'
import type { ClockId, RawEvent } from '../lib/types'

const clocks: ClockId[] = ['A', 'B']

function eventsOf(clock: ClockId): RawEvent[] {
  return state.events
    .filter((e) => e.clock === clock)
    .sort((x, y) => x.reading - y.reading || x.seq - y.seq)
}

function pairStatus(e: RawEvent): { text: string; cls: string } {
  const p = state.pairs.find((x) => x.aId === e.id || x.bId === e.id)
  if (!p) return { text: '未配对', cls: 'badge-neutral' }
  if (p.reviewed) return { text: '已核对', cls: 'badge-good' }
  return { text: '待核对', cls: 'badge-ghost' }
}

function kindCls(kind: string): string {
  if (kind === 'interp') return 'badge-interp'
  if (kind === 'extrap') return 'badge-extrap'
  return 'badge-crit'
}

const totalExtrap = computed(() => state.events.filter((e) => bundle.value.byEvent.get(e.id)?.kind === 'extrap').length)
</script>

<template>
  <section class="card" aria-label="两边原始信号记录">
    <div class="card-head">
      <div>
        <h2 class="card-title">原始信号记录与换算位置</h2>
        <p class="card-sub">
          每行是一次上报的原读数；换算时刻分「区间内插」与「范围外推」两类展示。共
          <b class="tnum"> {{ state.events.length }} </b> 条，其中校准范围外
          <b class="tnum" style="color:var(--warning-strong)">{{ totalExtrap }}</b> 条。点击行可在右侧配对面板查看候选。
        </p>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px" class="tables-grid">
      <div v-for="clock in clocks" :key="clock">
        <div class="table-clock-head">
          <span class="legend-swatch" :style="{ background: clock === 'A' ? 'var(--series-a)' : 'var(--series-b)' }"></span>
          <b>练习钟 {{ clock }}</b>
          <span class="muted small">{{ eventsOf(clock).length }} 条上报（按本钟读数排序）</span>
        </div>
        <div class="table-scroll" style="max-height:420px">
          <table class="data-table">
            <thead>
              <tr>
                <th>本钟原读数</th>
                <th>换算参考时刻</th>
                <th>换算</th>
                <th>配对</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="e in eventsOf(clock)"
                :key="e.id"
                :class="{ selected: state.selectedEventId === e.id }"
                :title="e.note ?? (e.sampleTag ? '样例注入标记：' + e.sampleTag : '')"
                @click="actions.selectEvent(e.id)"
              >
                <td class="tnum">
                  <span :style="{ color: clock === 'A' ? 'var(--series-a)' : 'var(--series-b)', fontWeight: 700 }">
                    {{ formatTime(e.reading, 1) }}
                  </span>
                  <span v-if="e.sampleTag === 'duplicate'" class="badge badge-warn" style="margin-left:6px">重复</span>
                  <span v-else-if="e.sampleTag === 'early-out'" class="badge badge-extrap" style="margin-left:6px">校准前</span>
                  <span v-else-if="e.sampleTag === 'late-out'" class="badge badge-extrap" style="margin-left:6px">校准后</span>
                </td>
                <td class="tnum">
                  {{ bundle.byEvent.get(e.id)?.ref != null ? formatTime(bundle.byEvent.get(e.id)!.ref!, 1) : '无法换算' }}
                </td>
                <td>
                  <span class="badge" :class="kindCls(bundle.byEvent.get(e.id)?.kind ?? 'none')">
                    {{ kindLabel(bundle.byEvent.get(e.id)?.kind ?? 'none') }}
                  </span>
                </td>
                <td>
                  <span class="badge" :class="pairStatus(e).cls">{{ pairStatus(e).text }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.table-clock-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 2px 8px;
  font-size: 13.5px;
}
@media (max-width: 980px) {
  .tables-grid {
    grid-template-columns: minmax(0, 1fr) !important;
  }
}
</style>

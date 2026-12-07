<script setup lang="ts">
import { computed } from 'vue'
import { state, actions, bundle, gapMap, eventsById } from '../store'
import { candidatesFor, type Candidate } from '../lib/pairing'
import { formatDelta, formatTime } from '../lib/time'
import type { PairLink } from '../lib/types'

const selectedEvent = computed(() => state.events.find((e) => e.id === state.selectedEventId) ?? null)

const oppositeEvents = computed(() =>
  selectedEvent.value ? state.events.filter((e) => e.clock !== selectedEvent.value!.clock) : [],
)

const candidates = computed<Candidate[]>(() => {
  if (!selectedEvent.value) return []
  return candidatesFor(
    selectedEvent.value,
    oppositeEvents.value,
    eventsById.value,
    bundle.value.byEvent,
    state.pairs,
    state.tolerance,
  )
})

const selectedPair = computed<PairLink | undefined>(() =>
  state.pairs.find((p) => p.id === state.selectedPairId) ??
  state.pairs.find((p) => p.aId === state.selectedEventId || p.bId === state.selectedEventId),
)

const currentPartnerId = computed<string | null>(() => {
  const p = selectedPair.value
  if (!p || !selectedEvent.value) return null
  return p.aId === selectedEvent.value.id ? p.bId : p.aId
})

const sortedPairs = computed(() => {
  return [...state.pairs].sort((p, q) => {
    const gp = gapMap.value.get(p.id)
    const gq = gapMap.value.get(q.id)
    const fp = gp?.withinTol ? 0 : 1
    const fq = gq?.withinTol ? 0 : 1
    // 超容差（fp=1）排在最前，便于优先处理
    if (fp !== fq) return fq - fp
    return (gp?.absGap ?? 0) - (gq?.absGap ?? 0)
  })
})

function pairReading(p: PairLink, clock: 'A' | 'B'): string {
  const id = clock === 'A' ? p.aId : p.bId
  const e = eventsById.value.get(id)
  return e ? formatTime(e.reading, 1) : '?'
}

function pairGapText(p: PairLink): string {
  const g = gapMap.value.get(p.id)
  return g?.gap != null ? formatDelta(g.gap) : '—'
}

function choose(c: Candidate): void {
  if (!selectedEvent.value) return
  actions.chooseCandidate(selectedEvent.value.id, c.event.id)
}

function locateFreed(id: string): void {
  actions.focusEvent(id)
}

function clearPairs(): void {
  if (!window.confirm('清空全部配对（含人工配对）？校准与事件不受影响。')) return
  state.pairs = []
  state.selectedPairId = null
  state.selectedEventId = null
}
</script>

<template>
  <section class="card" aria-label="容差配对与人工核对">
    <div class="card-head">
      <div>
        <h2 class="card-title">配对与核对</h2>
        <p class="card-sub">按换算后的参考时刻以容差辅助配对；人工选择时可看到所有候选与被挤掉的信号</p>
      </div>
    </div>

    <!-- 容差与批量操作 -->
    <div class="tolerance-row">
      <label for="tol-range" class="small" style="font-weight:700;white-space:nowrap">时间容差</label>
      <input id="tol-range" v-model.number="state.tolerance" type="range" min="0" max="120" step="1" style="flex:1" />
      <span class="badge badge-neutral tnum" style="min-width:64px;justify-content:center">±{{ state.tolerance }}s</span>
      <button class="btn btn-primary btn-sm" @click="actions.runAutoMatch()">自动配对</button>
      <button class="btn btn-sm" @click="actions.confirmAll()" :disabled="!state.pairs.length">全部核对</button>
      <button class="btn btn-sm btn-ghost" @click="clearPairs" :disabled="!state.pairs.length">清空</button>
    </div>

    <!-- 被挤掉提示 -->
    <div v-if="state.displacement" class="banner banner-crit" role="alert" style="margin-top:10px">
      <span class="banner-icon">⛔</span>
      <div style="flex:1">
        <p>{{ state.displacement.message }}</p>
        <div class="row-actions" style="margin-top:6px">
          <button
            v-for="id in state.displacement.freedEventIds"
            :key="id"
            class="btn btn-sm btn-crit"
            @click="locateFreed(id)"
          >
            定位被挤掉的信号
          </button>
          <button class="btn btn-sm btn-ghost" @click="actions.dismissDisplacement()">知道了</button>
        </div>
      </div>
    </div>

    <!-- 候选区 -->
    <div class="candidate-box">
      <template v-if="selectedEvent">
        <div class="candidate-head">
          <span class="badge" :class="selectedEvent.clock === 'A' ? 'badge-a' : 'badge-b'">钟 {{ selectedEvent.clock }} 已选</span>
          <b class="tnum">原读数 {{ formatTime(selectedEvent.reading, 1) }}</b>
          <span class="small muted">
            换算参考 {{ bundle.byEvent.get(selectedEvent.id)?.ref != null ? formatTime(bundle.byEvent.get(selectedEvent.id)!.ref!, 1) : '—' }}
            · {{ bundle.byEvent.get(selectedEvent.id)?.kind === 'extrap' ? '范围外推' : bundle.byEvent.get(selectedEvent.id)?.kind === 'interp' ? '区间内插' : '无法换算' }}
          </span>
          <div class="spacer"></div>
          <button class="icon-btn" aria-label="取消选择" @click="actions.selectEvent(null)">✕</button>
        </div>

        <p class="small muted" style="margin:6px 0 8px">
          对侧候选按时间距离排序，窗口 ±{{ Math.max(state.tolerance * 4, 120) }}s。虚线框表示该候选已被其它配对占用——选中它会改配并挤掉旧配对。
        </p>

        <div v-if="candidates.length" class="candidate-list">
          <button
            v-for="c in candidates"
            :key="c.event.id"
            class="candidate-item"
            :class="{
              chosen: c.event.id === currentPartnerId,
              occupied: !!c.occupiedBy && c.event.id !== currentPartnerId,
            }"
            @click="choose(c)"
          >
            <span class="badge" :class="c.event.clock === 'A' ? 'badge-a' : 'badge-b'">钟{{ c.event.clock }}</span>
            <span class="candidate-meta">
              <span class="cand-line1">
                <b class="tnum">{{ formatTime(c.event.reading, 1) }}</b>
                <span class="tnum" :style="{ color: c.withinTol ? 'var(--good-text)' : 'var(--critical)', fontWeight: 700 }">
                  {{ formatDelta(c.delta) }}
                </span>
                <span class="badge" :class="c.withinTol ? 'badge-good' : 'badge-crit'">
                  {{ c.withinTol ? '容差内' : '超出容差' }}
                </span>
                <span v-if="c.event.id === currentPartnerId" class="badge badge-good">当前配对 ✓</span>
                <span v-else-if="c.occupiedBy" class="badge badge-ghost">
                  已占用 · 对侧 {{ c.occupiedPartner ? `钟${c.occupiedPartner.clock} ${formatTime(c.occupiedPartner.reading, 1)}` : '已配对' }}
                </span>
                <span v-if="c.event.sampleTag === 'duplicate'" class="badge badge-warn">重复报</span>
              </span>
              <span class="cand-line2 tnum">
                换算 {{ c.converted.ref !== null ? formatTime(c.converted.ref, 1) : '—' }} ·
                {{ c.converted.kind === 'extrap' ? '范围外推' : c.converted.kind === 'interp' ? '区间内插' : '无法换算' }}
              </span>
            </span>
            <span class="btn btn-sm" style="pointer-events:none">配对 →</span>
          </button>
        </div>
        <div v-else class="empty-hint">当前窗口内没有对侧信号。可调大容差，或在下方信号表 / 时间线上点选其它事件。</div>
      </template>
      <div v-else class="empty-hint">
        点击时间线上的信号圆点、或下方「原始信号记录」表中的任意一行，这里会列出对侧全部候选及竞争情况。
      </div>
    </div>

    <!-- 配对清单 -->
    <div class="pair-list-head">
      <h3 style="margin:14px 0 8px;font-size:13px">配对清单（{{ state.pairs.length }}）</h3>
      <span class="small muted">超容差的老配对会保留并标红；重新自动配对不会删除人工配对</span>
    </div>
    <div class="pair-list">
      <div
        v-for="p in sortedPairs"
        :key="p.id"
        class="pair-item"
        :class="{ selected: state.selectedPairId === p.id, flagged: gapMap.get(p.id)?.withinTol === false }"
        @click="actions.selectPair(p.id)"
      >
        <span class="badge" :class="p.source === 'manual' ? 'badge-ghost' : 'badge-neutral'">
          {{ p.source === 'manual' ? '人工' : '自动' }}
        </span>
        <span class="pair-route">
          <span class="badge badge-a">A {{ pairReading(p, 'A') }}</span>
          <span class="arrow tnum">{{ pairGapText(p) }}</span>
          <span class="badge badge-b">B {{ pairReading(p, 'B') }}</span>
        </span>
        <span v-if="gapMap.get(p.id)?.withinTol === false" class="badge badge-crit" title="校准调整后两侧偏差超过当前容差">⚠ 超容差</span>
        <span v-else-if="p.reviewed" class="badge badge-good">已核对</span>
        <span v-else class="badge badge-neutral">待核对</span>
        <button
          class="icon-btn"
          :title="p.reviewed ? '取消核对' : '核对此配对（进入导出）'"
          :style="p.reviewed ? { color: 'var(--good)' } : {}"
          @click.stop="p.reviewed ? actions.unconfirmPair(p.id) : actions.confirmPair(p.id)"
        >
          {{ p.reviewed ? '✓' : '○' }}
        </button>
        <button class="icon-btn" title="删除配对" @click.stop="actions.removePair(p.id)">✕</button>
      </div>
      <div v-if="!state.pairs.length" class="empty-hint">还没有配对。点「自动配对」按容差生成建议，或点选信号后人工指定。</div>
    </div>
  </section>
</template>

<style scoped>
.tolerance-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  background: var(--surface-2);
  border: 1px solid var(--grid);
  border-radius: 10px;
  padding: 10px 12px;
}
.candidate-box {
  margin-top: 12px;
  border: 1px solid var(--grid);
  border-radius: 12px;
  padding: 12px;
  background: var(--surface);
}
.candidate-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.empty-hint {
  font-size: 12.5px;
  color: var(--muted);
  background: var(--surface-2);
  border: 1px dashed var(--axis);
  border-radius: 10px;
  padding: 14px;
  text-align: center;
}
.pair-list-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
</style>

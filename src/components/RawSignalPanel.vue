<script setup lang="ts">
import { computed, ref } from 'vue'
import { store } from '../store/review'
import { analyzeReceiptOrder, fmtTime, placementHint } from '../engine/timing'
import type { SignalView } from '../types'
import { laneColor } from '../utils/lane'
import Icon from './Icon.vue'

const props = defineProps<{ raceId: string }>()
const session = store.sessions[props.raceId]
const race = session.race

const laneFilter = ref<number | 'all'>('all')
const receiptMap = computed(() => analyzeReceiptOrder(session.raw))
const views = computed(() => store.views(session))
const resByLane = computed(() => {
  const map: Record<number, ReturnType<typeof store.resolution>> = {}
  for (let lane = 1; lane <= race.laneCount; lane++) map[lane] = store.resolution(session, lane)
  return map
})

interface RowModel {
  key: string
  kind: 'raw' | 'manual'
  id: string
  seq: number
  rawLane: number | null
  effectiveLane: number
  t: number
  device: string
  wall: string
  note?: string
  late: boolean
  excluded: boolean
  overridden: boolean
  usedLabel: string | null
  disposition: string
  dupGroup: boolean
  placement: string
  linkedCp: string | null
  selected: boolean
  manualSource?: string
}

function buildRowFromView(v: SignalView): RowModel | null {
  const res = resByLane.value[v.lane]
  if (!res) return null
  const receipt = v.raw ? receiptMap.value.get(v.id) : undefined
  const adoptedSlot = res.slots.find((s) => s.adoptedId === v.id) ?? null
  const clusterSlot = res.slots.find((s) => s.cluster?.signals.some((x) => x.id === v.id)) ?? null
  const excluded = Boolean(session.data.excluded[v.id])
  const overridden = v.origin === 'raw' && session.data.laneOverrides[v.id] !== undefined
  const placement = placementHint(v, res)

  let disposition = '未对位 / 多余信号'
  if (excluded) disposition = '已人工弃用'
  else if (adoptedSlot) disposition = `已采用 · ${adoptedSlot.checkpoint.label}`
  else if (clusterSlot?.cluster?.duplicate) disposition = '疑似重复候选'
  else if (clusterSlot) disposition = `属于「${clusterSlot.checkpoint.label}」簇`

  return {
    key: v.id,
    kind: v.origin === 'manual' ? 'manual' : 'raw',
    id: v.id,
    seq: v.seq,
    rawLane: v.raw?.rawLane ?? null,
    effectiveLane: v.lane,
    t: v.t,
    device: v.raw?.device ?? `补登 · ${v.supplement?.source ?? ''}`,
    wall: v.raw?.wall ?? race.checkpoints.find((c) => c.id === v.supplement?.checkpointId)?.label ?? '',
    note: v.raw?.note ?? v.supplement?.reason,
    late: Boolean(receipt?.late),
    excluded,
    overridden,
    usedLabel: adoptedSlot?.checkpoint.label ?? null,
    disposition,
    dupGroup: Boolean(clusterSlot?.cluster?.duplicate),
    placement,
    linkedCp: adoptedSlot?.checkpoint.id ?? clusterSlot?.checkpoint.id ?? null,
    selected: store.ui.selectedSignalId === v.id,
    manualSource: v.supplement?.source,
  }
}

const rawRows = computed<RowModel[]>(() => {
  return session.raw
    .slice()
    .sort((a, b) => a.seq - b.seq)
    .map((r) => views.value.find((v) => v.id === r.id))
    .filter((v): v is SignalView => Boolean(v))
    .map((v) => buildRowFromView(v))
    .filter((r): r is RowModel => Boolean(r))
    .filter((r) => laneFilter.value === 'all' || r.effectiveLane === laneFilter.value)
})

const manualRows = computed<RowModel[]>(() => {
  return session.data.supplements
    .filter((s) => s.raceId === props.raceId)
    .map((s) => views.value.find((v) => v.id === s.id))
    .filter((v): v is SignalView => Boolean(v))
    .map((v) => buildRowFromView(v))
    .filter((r): r is RowModel => Boolean(r))
    .filter((r) => laneFilter.value === 'all' || r.effectiveLane === laneFilter.value)
})

function locate(row: RowModel) {
  store.selectSignal(row.id)
  store.focusLaneNode(row.effectiveLane, row.linkedCp)
  document
    .getElementById(`lane-card-${props.raceId}-${row.effectiveLane}`)
    ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function review(row: RowModel) {
  store.openDrawer(props.raceId, row.effectiveLane, row.linkedCp ?? race.checkpoints[0].id)
}
</script>

<template>
  <div class="raw-panel" style="flex: 1; min-height: 0; display: flex; flex-direction: column">
    <div class="side-filters">
      <button
        class="filter-chip"
        :class="{ active: laneFilter === 'all' }"
        @click="laneFilter = 'all'"
      >
        全部泳道
      </button>
      <button
        v-for="lane in race.laneCount"
        :key="lane"
        class="filter-chip"
        :class="{ active: laneFilter === lane }"
        :style="laneFilter === lane ? { background: laneColor(lane), borderColor: laneColor(lane) } : { color: laneColor(lane) }"
        @click="laneFilter = lane"
      >
        <span class="num">L{{ lane }}</span>
      </button>
    </div>

    <div class="side-scroll">
      <div v-if="!rawRows.length && !manualRows.length" class="empty-state">
        <div class="es-icon"><Icon name="signal" :size="30" /></div>
        <p>该泳道没有信号记录</p>
      </div>

      <article
        v-for="row in rawRows"
        :key="row.key"
        class="raw-row"
        :class="{ selected: row.selected, excluded: row.excluded }"
        @click="locate(row)"
      >
        <div class="raw-seq" :title="`主机接收顺序 #${row.seq}`">#{{ String(row.seq).padStart(2, '0') }}</div>
        <div class="raw-main">
          <div class="raw-line1">
            <span class="raw-id">{{ row.id }}</span>
            <span class="raw-time">{{ fmtTime(row.t) }}</span>
            <span
              class="lane-chip"
              :class="{ override: row.overridden }"
              :style="{ background: laneColor(row.effectiveLane) }"
              :title="row.rawLane !== null && row.rawLane !== row.effectiveLane ? `硬件原报 ${row.rawLane} 道，已改派至 ${row.effectiveLane} 道` : `硬件上报 ${row.effectiveLane} 道`"
            >
              {{ row.rawLane !== null && row.rawLane !== row.effectiveLane ? `${row.rawLane}→${row.effectiveLane}` : `L${row.effectiveLane}` }}
            </span>
            <span class="raw-badges">
              <span v-if="row.late" class="tag tag-late"><Icon name="clock" :size="10" /> 迟到包</span>
              <span v-if="row.dupGroup" class="tag tag-dup">疑似重复簇</span>
              <span v-if="row.excluded" class="tag tag-excluded">已弃用</span>
              <span v-else-if="row.usedLabel" class="tag tag-used"><Icon name="check" :size="10" /> {{ row.disposition }}</span>
              <span v-else class="tag tag-cand">{{ row.disposition }}</span>
              <span v-if="row.overridden" class="tag tag-reassign">已改派</span>
            </span>
          </div>
          <div class="raw-meta">{{ row.device }} · {{ row.wall }}</div>
          <div class="raw-hint"><Icon name="swap" :size="11" /> {{ row.placement }}</div>
          <div v-if="row.note" class="raw-note" :title="row.note">
            <Icon name="doc" :size="11" /> <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ row.note }}</span>
          </div>
        </div>
        <div class="raw-actions" @click.stop>
          <button class="btn btn-xs btn-primary" @click="review(row)">
            <Icon name="eye" :size="12" /> 复核
          </button>
          <button class="btn btn-xs" @click="store.openReassign(raceId, row.id)">
            <Icon name="swap" :size="12" /> 改派
          </button>
          <button
            class="btn btn-xs"
            :class="row.excluded ? 'btn-success' : ''"
            :title="row.excluded ? '恢复参与对位' : '标记为不采用（疑似重复/无效）'"
            @click="store.toggleExcluded(raceId, row.id)"
          >
            <Icon :name="row.excluded ? 'check' : 'ban'" :size="12" />
            {{ row.excluded ? '恢复' : '弃用' }}
          </button>
        </div>
      </article>

      <template v-if="manualRows.length">
        <div style="padding: 10px 14px 4px; font-size: 11px; font-weight: 800; color: var(--purple); letter-spacing: .5px">
          人工补登记录（不进入原始接收顺序）
        </div>
        <article
          v-for="row in manualRows"
          :key="row.key"
          class="raw-row"
          :class="{ selected: row.selected }"
          @click="locate(row)"
        >
          <div class="raw-seq" style="background: #f3eafe; color: var(--purple)">补</div>
          <div class="raw-main">
            <div class="raw-line1">
              <span class="raw-id" style="color: var(--purple)">{{ row.id }}</span>
              <span class="raw-time">{{ fmtTime(row.t) }}</span>
              <span class="lane-chip" :style="{ background: laneColor(row.effectiveLane) }">L{{ row.effectiveLane }}</span>
              <span class="tag tag-manual">补登·{{ row.manualSource }}</span>
              <span v-if="row.usedLabel" class="tag tag-used"><Icon name="check" :size="10" /> 已采用·{{ row.usedLabel }}</span>
              <span v-else class="tag tag-cand">补登候选</span>
            </div>
            <div class="raw-meta">{{ row.wall }} · 原因：{{ row.note }}</div>
            <div class="raw-hint"><Icon name="swap" :size="11" /> {{ row.placement }}</div>
          </div>
          <div class="raw-actions" @click.stop>
            <button class="btn btn-xs btn-primary" @click="review(row)">
              <Icon name="eye" :size="12" /> 复核
            </button>
          </div>
        </article>
      </template>
    </div>
  </div>
</template>

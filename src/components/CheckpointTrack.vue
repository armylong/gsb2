<script setup lang="ts">
import { computed } from 'vue'
import type { LaneResolution, RaceDef, ResolvedSlot } from '../types'
import { store } from '../store/review'
import { fmtTime } from '../engine/timing'
import { laneColor } from '../utils/lane'
import Icon from './Icon.vue'

const props = defineProps<{
  race: RaceDef
  raceId: string
  lane: number
  res: LaneResolution
  flashCp: string | null
}>()

const laneStyle = computed(() => ({
  '--lane': laneColor(props.lane),
  '--lane-tint': `${laneColor(props.lane)}2e`,
}))

function open(slot: ResolvedSlot) {
  store.openDrawer(props.raceId, props.lane, slot.checkpoint.id)
}

/** 相邻两个节点之间的分段（直接取两端采用时间） */
function connector(i: number) {
  const a = props.res.slots[i]
  const b = props.res.slots[i + 1]
  if (!a?.signal || !b?.signal) {
    return { text: '—', cls: 'error', delta: null as number | null }
  }
  const delta = b.signal.t - a.signal.t
  let cls = ''
  if (delta < props.race.minSplitSec - 0.0005 || delta > props.race.maxSplitSec + 0.0005) cls = 'warn'
  return { text: `${delta.toFixed(3)}s`, cls, delta }
}
</script>

<template>
  <div class="track" :style="laneStyle">
    <template v-for="(slot, i) in res.slots" :key="slot.checkpoint.id">
      <div
        class="tnode"
        :class="[
          `state-${slot.status}`,
          { flash: flashCp === slot.checkpoint.id },
        ]"
        role="button"
        tabindex="0"
        :aria-label="`${lane}道 ${slot.checkpoint.label} 节点复核`"
        @click="open(slot)"
        @keydown.enter="open(slot)"
      >
        <span v-if="slot.status === 'duplicate'" class="node-badge">
          <span class="node-badge-pill badge-dup">疑似重复 ×{{ slot.cluster?.signals.length }}</span>
        </span>
        <span v-else-if="slot.status === 'missing'" class="node-badge">
          <span class="node-badge-pill badge-missing">缺失·补登</span>
        </span>
        <span v-else-if="slot.status === 'conflict'" class="node-badge">
          <span class="node-badge-pill badge-issue">冲突</span>
        </span>
        <span v-else-if="slot.signal?.origin === 'manual'" class="node-badge">
          <span class="node-badge-pill badge-manual">补登</span>
        </span>

        <span class="node-circle">
          <Icon v-if="slot.status === 'missing'" name="plus" :size="18" />
          <template v-else>{{ slot.checkpoint.short }}</template>
        </span>
        <span class="node-label">{{ slot.checkpoint.label }}</span>
        <span class="node-time num">
          <template v-if="slot.signal">{{ fmtTime(slot.signal.t) }}</template>
          <template v-else>—:——.———</template>
        </span>
        <span class="node-signal" :title="slot.adoptedId ?? '无采用信号'">
          {{ slot.adoptedId ?? '未对位' }}
        </span>
      </div>

      <div v-if="i < res.slots.length - 1" class="tconnector" :class="connector(i).cls">
        <span class="conn-split num">
          <Icon v-if="connector(i).cls" :name="connector(i).cls === 'error' ? 'alert' : 'clock'" :size="11" />
          {{ connector(i).text }}
        </span>
      </div>
    </template>
  </div>
</template>

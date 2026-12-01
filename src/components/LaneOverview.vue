<script setup lang="ts">
import { computed } from 'vue'
import { store } from '../store/review'
import { fmtTime } from '../engine/timing'
import { laneColor } from '../utils/lane'

const props = defineProps<{ raceId: string }>()
const session = store.sessions[props.raceId]

const chips = computed(() =>
  Array.from({ length: session.race.laneCount }, (_, idx) => {
    const lane = idx + 1
    const res = store.resolution(session, lane)
    const st = store.laneConfirmState(session, lane)
    return { lane, res, st, color: laneColor(lane) }
  }),
)

function jump(lane: number) {
  store.focusLaneNode(lane)
  document.getElementById(`lane-card-${props.raceId}-${lane}`)?.scrollIntoView({
    behavior: 'smooth',
    block: 'start',
  })
}
</script>

<template>
  <div class="overview">
    <div class="overview-title">
      <span class="lane-dot" style="background: var(--navy); width: 10px; height: 10px; border-radius: 3px; display: inline-block"></span>
      本场成绩总览
      <span class="muted small">（点击泳道跳转）</span>
    </div>
    <div class="overview-chips">
      <button
        v-for="c in chips"
        :key="c.lane"
        class="ov-chip"
        :class="c.st.confirmed ? 'is-confirmed' : c.st.stale ? 'is-stale' : 'is-pending'"
        :style="{ '--lane': c.color }"
        @click="jump(c.lane)"
      >
        <span class="lane-dot" :style="{ background: c.color }">{{ c.lane }}</span>
        <span class="ov-time" :style="{ color: c.res.finalTime !== null ? 'var(--ink)' : 'var(--danger)' }">
          {{ c.res.finalTime !== null ? fmtTime(c.res.finalTime) : '缺成绩' }}
        </span>
        <span class="ov-state" :style="{ color: c.st.confirmed ? 'var(--ok)' : c.st.stale ? 'var(--warn)' : 'var(--ink-3)' }">
          {{ c.st.confirmed ? '有效' : c.st.stale ? '待复核' : c.res.complete ? '待确认' : '有缺失' }}
        </span>
      </button>
    </div>
  </div>
</template>

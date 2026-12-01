<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { store } from '../store/review'
import { fmtTime } from '../engine/timing'
import { laneColor, laneTint } from '../utils/lane'
import CheckpointTrack from './CheckpointTrack.vue'
import Icon from './Icon.vue'

const props = defineProps<{ raceId: string; lane: number }>()

const session = store.sessions[props.raceId]
const race = session.race

const res = computed(() => store.resolution(session, props.lane))
const state = computed(() => store.laneConfirmState(session, props.lane))
const laneSignalCount = computed(
  () => store.views(session).filter((v) => v.lane === props.lane).length,
)
const canUndo = computed(() => session.txns.some((t) => !t.undone && t.lanes.includes(props.lane)))

const flash = ref(false)
const flashCp = ref<string | null>(null)
watch(
  () => store.ui.focusNonce,
  () => {
    if (store.ui.focusLane !== props.lane) return
    flashCp.value = store.ui.focusCpId
    flash.value = true
    window.setTimeout(() => {
      flash.value = false
    }, 2600)
  },
)

const cardStyle = computed(() => ({
  '--lane': laneColor(props.lane),
  '--lane-tint': laneTint(props.lane, 0.12),
}))

function scrollIntoView() {
  document.getElementById(`lane-card-${props.raceId}-${props.lane}`)?.scrollIntoView({
    behavior: 'smooth',
    block: 'start',
  })
}

function openIssue(cpId: string) {
  store.openDrawer(props.raceId, props.lane, cpId)
}

function confirmFinish() {
  store.confirmLane(props.raceId, props.lane)
}
</script>

<template>
  <article
    :id="`lane-card-${raceId}-${lane}`"
    class="lane-card"
    :class="{ flash }"
    :style="cardStyle"
  >
    <header class="lane-head">
      <div class="lane-badge" :style="{ background: `linear-gradient(150deg, ${laneColor(lane)}, ${laneColor(lane)}cc)` }">
        {{ lane }}
      </div>
      <div class="lane-id">
        <div class="lane-name">
          第 {{ lane }} 泳道
          <span v-if="state.confirmed" class="status-pill confirmed">
            <Icon name="check-circle" :size="13" /> 已确认 · 成绩有效
          </span>
          <span v-else-if="state.stale" class="status-pill stale">
            <Icon name="alert" :size="13" /> 结果变更 · 回到待复核
          </span>
          <span v-else class="status-pill pending">
            <Icon name="clock" :size="13" /> 待复核
          </span>
        </div>
        <div class="lane-meta">
          {{ race.distanceM }}m · {{ race.checkpoints.length }} 个节点 · 本道信号 {{ laneSignalCount }} 条
          <template v-if="state.confirmation"> · 确认时间 {{ state.confirmation.at }}</template>
        </div>
      </div>

      <div class="lane-result">
        <div class="lr-label">终点成绩</div>
        <div v-if="res.finalTime !== null" class="lr-time">{{ fmtTime(res.finalTime) }}</div>
        <div v-else class="lr-time missing">缺终点</div>
      </div>

      <div class="lane-actions">
        <button
          class="btn btn-sm btn-success"
          :disabled="!res.complete"
          :title="res.complete ? '确认本道完赛成绩' : '仍有缺失节点，补齐后才能确认'"
          @click="confirmFinish"
        >
          <Icon name="check" :size="14" /> 确认完赛
        </button>
        <button class="btn btn-sm" @click="store.openAdd(raceId, lane, null)">
          <Icon name="plus" :size="14" /> 补登
        </button>
        <button
          class="btn btn-sm"
          :disabled="!canUndo"
          title="撤回本泳道最近一次人工操作（跨泳道改派会两侧一起撤）"
          @click="store.undoLane(raceId, lane)"
        >
          <Icon name="undo" :size="14" /> 撤回
        </button>
      </div>
    </header>

    <div class="lane-body">
      <CheckpointTrack
        :race="race"
        :race-id="raceId"
        :lane="lane"
        :res="res"
        :flash-cp="flashCp"
      />

      <div v-if="res.issues.length" class="issue-list">
        <template v-for="slot in res.slots" :key="slot.checkpoint.id">
          <button
            v-for="(iss, idx) in slot.issues"
            :key="`${slot.checkpoint.id}-${idx}`"
            class="issue-row"
            :class="iss.level"
            @click="openIssue(slot.checkpoint.id)"
          >
            <span class="ii-icon">
              <Icon :name="iss.code === 'missing' ? 'plus' : iss.level === 'error' ? 'alert' : 'info'" :size="15" />
            </span>
            <span>
              <b>「{{ slot.checkpoint.label }}」</b> {{ iss.message }}
            </span>
            <span class="ii-go">处理 →</span>
          </button>
        </template>
      </div>

      <div class="lane-foot">
        <span class="hint-text">点击时间轴节点可选择采用信号、查看下游趟次影响；点击问题条直达复核。</span>
        <button class="btn btn-xs btn-ghost" @click="scrollIntoView">
          <Icon name="eye" :size="13" /> 定位本道
        </button>
      </div>
    </div>
  </article>
</template>

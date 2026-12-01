<script setup lang="ts">
import { computed, ref } from 'vue'
import { store, type ReassignTarget } from '../store/review'
import { diffResolutions, fmtTime } from '../engine/timing'
import { laneColor } from '../utils/lane'
import Icon from './Icon.vue'

const props = defineProps<{ target: ReassignTarget }>()
const session = store.sessions[props.target.raceId]
const race = session.race

const raw = session.raw.find((r) => r.id === props.target.signalId) ?? null
const currentLane = raw ? session.data.laneOverrides[raw.id] ?? raw.rawLane : 0
const targetLane = ref<number | null>(null)

const sim = computed(() => {
  if (targetLane.value === null || !raw) return null
  return store.simulateReassign(props.target.raceId, raw.id, targetLane.value)
})

const fromDiffs = computed(() => (sim.value ? diffResolutions(sim.value.beforeFrom, sim.value.afterFrom) : []))
const toDiffs = computed(() => (sim.value ? diffResolutions(sim.value.beforeTo, sim.value.afterTo) : []))

const fromWillChange = computed(() => Boolean(sim.value && sim.value.beforeFrom.signature !== sim.value.afterFrom.signature))
const toWillChange = computed(() => Boolean(sim.value && sim.value.beforeTo.signature !== sim.value.afterTo.signature))
const fromConfirmed = computed(() => (sim.value ? store.laneConfirmState(session, sim.value.fromLane).confirmed : false))
const toConfirmed = computed(() => (sim.value ? store.laneConfirmState(session, sim.value.targetLane).confirmed : false))

const affectedCount = computed(() => {
  if (!sim.value) return 0
  return [...fromDiffs.value, ...toDiffs.value].filter((d) => d.changed).length
})

function confirm() {
  if (targetLane.value === null || !raw) return
  const result = store.reassignSignal(props.target.raceId, raw.id, targetLane.value)
  if (result.ok) store.closeReassign()
  else store.toast(result.error ?? '改派失败', 'error')
}
</script>

<template>
  <div class="overlay-backdrop center" @click.self="store.closeReassign()">
    <div class="modal" role="dialog" aria-modal="true" aria-label="信号改派" style="width: min(680px, 100%)">
      <header class="overlay-head">
        <div>
          <h3>把信号改派到另一条泳道</h3>
          <div class="oh-sub">先查看两道受影响的分段，确认后才会写入；跨泳道操作会作为一条事务记录，撤回时两侧一起回滚。</div>
        </div>
        <button class="btn icon-btn overlay-close" aria-label="关闭" @click="store.closeReassign()">
          <Icon name="close" :size="18" />
        </button>
      </header>

      <div class="overlay-body">
        <section class="panel-card" v-if="raw">
          <h4><Icon name="signal" :size="15" /> 待改派信号</h4>
          <div class="current-adopt">
            <span class="mono" style="font-weight: 800; font-size: 15px">{{ raw.id }}</span>
            <span class="ca-time" style="font-size: 19px">{{ fmtTime(raw.t) }}</span>
            <span class="lane-chip" :style="{ background: laneColor(currentLane) }">当前 L{{ currentLane }}</span>
            <span class="small muted">{{ raw.device }} · {{ raw.wall }}</span>
          </div>
          <div v-if="raw.note" class="raw-note" style="margin-top: 7px">
            <Icon name="doc" :size="13" /> <span>{{ raw.note }}</span>
          </div>
        </section>

        <section class="panel-card">
          <h4><Icon name="swap" :size="15" /> 选择目标泳道</h4>
          <div class="reassign-targets">
            <button
              v-for="lane in race.laneCount"
              :key="lane"
              class="target-lane-btn"
              :class="{ selected: targetLane === lane, current: lane === currentLane }"
              :disabled="lane === currentLane"
              :style="targetLane === lane ? { background: laneColor(lane), borderColor: laneColor(lane) } : { color: laneColor(lane) }"
              @click="targetLane = lane"
            >
              {{ lane }}
            </button>
          </div>
        </section>

        <template v-if="sim">
          <div
            v-if="(fromConfirmed && fromWillChange) || (toConfirmed && toWillChange)"
            class="confirm-impact warn"
          >
            <Icon name="alert" :size="15" />
            <span>
              已确认完赛的泳道在结果改变后将自动回到「待复核」：
              <template v-if="fromConfirmed && fromWillChange">{{ sim.fromLane }} 道（原泳道）</template>
              <template v-if="fromConfirmed && fromWillChange && toConfirmed && toWillChange">、</template>
              <template v-if="toConfirmed && toWillChange">{{ sim.targetLane }} 道（目标泳道）</template>。
              未受影响的其他泳道仍照常显示有效成绩。
            </span>
          </div>
          <div v-else class="confirm-impact ok">
            <Icon name="check-circle" :size="15" />
            <span>本次改派共影响 {{ affectedCount }} 个节点对位；两道当前均无已确认成绩会失效。</span>
          </div>

          <section class="affected-grid">
            <div class="affected-col">
              <div class="affected-col-head" :style="{ background: laneColor(sim.fromLane) }">
                <Icon name="undo" :size="14" /> {{ sim.fromLane }} 道 · 移出后
              </div>
              <div class="affected-col-body">
                <div v-for="d in fromDiffs" :key="d.checkpointId" class="aff-row" :class="{ changed: d.changed }">
                  <span class="aff-cp">{{ d.label }}</span>
                  <span class="aff-val">
                    <template v-if="d.changed">
                      {{ d.beforeId ?? '缺失' }} → {{ d.afterId ?? '缺失' }}
                      <br />
                      <span class="muted">{{ d.beforeT !== null ? fmtTime(d.beforeT) : '—' }} → {{ d.afterT !== null ? fmtTime(d.afterT) : '—' }}</span>
                    </template>
                    <template v-else>不变 · {{ d.afterId ?? '缺失' }}</template>
                  </span>
                </div>
              </div>
            </div>

            <div class="affected-col">
              <div class="affected-col-head" :style="{ background: laneColor(sim.targetLane) }">
                <Icon name="plus" :size="14" /> {{ sim.targetLane }} 道 · 移入后
              </div>
              <div class="affected-col-body">
                <div v-for="d in toDiffs" :key="d.checkpointId" class="aff-row" :class="{ changed: d.changed }">
                  <span class="aff-cp">{{ d.label }}</span>
                  <span class="aff-val">
                    <template v-if="d.changed">
                      {{ d.beforeId ?? '缺失' }} → {{ d.afterId ?? '缺失' }}
                      <br />
                      <span class="muted">{{ d.beforeT !== null ? fmtTime(d.beforeT) : '—' }} → {{ d.afterT !== null ? fmtTime(d.afterT) : '—' }}</span>
                    </template>
                    <template v-else>不变 · {{ d.afterId ?? '缺失' }}</template>
                  </span>
                </div>
              </div>
            </div>
          </section>
        </template>
        <div v-else class="empty-state" style="padding: 24px">
          <p>选择目标泳道后，这里会显示两道受影响的分段预览。</p>
        </div>
      </div>

      <footer class="overlay-foot">
        <button class="btn" @click="store.closeReassign()">取消</button>
        <button class="btn btn-primary" :disabled="targetLane === null" @click="confirm">
          <Icon name="swap" :size="15" /> 确认改派到 {{ targetLane ?? '—' }} 道
        </button>
      </footer>
    </div>
  </div>
</template>

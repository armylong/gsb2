<script setup lang="ts">
// 在某一段中间插入保温：位置按「段内分钟」或「到达温度」指定，
// 引擎把原段精确拆成两段，接缝温度 = 插入时刻温度，保证接得上。
import { computed, ref } from 'vue'
import type { Plan } from '../types'
import { getPlan, applyInsert, ui } from '../store'
import { compilePlan, insertHoldIntoSegment } from '../engine/schedule'
import { formatDuration, formatNumber } from '../lib/clock'
import MiniCurve from './MiniCurve.vue'

const props = defineProps<{ planId: 'A' | 'B'; segmentId: string }>()

const plan = computed<Plan>(() => getPlan(props.planId))
const segIndex = computed(() => plan.value.segments.findIndex((s) => s.id === props.segmentId))
const seg = computed(() => plan.value.segments[segIndex.value])
const originalCompiled = computed(() => compilePlan(plan.value))
const cs = computed(() => originalCompiled.value.segments[segIndex.value])

const positionBy = ref<'time' | 'temp'>(seg.value?.timingMode === 'rate' ? 'temp' : 'time')
const timeMinutes = ref(Math.max(1, Math.round((cs.value?.duration ?? 30) / 2)))
const atTemp = ref(Math.round(((cs.value?.tempIn ?? 20) + (seg.value?.targetTemp ?? 100)) / 2 / 5) * 5)
const holdMinutes = ref(20)

const position = computed(() =>
  positionBy.value === 'time'
    ? ({ by: 'time', minutes: Math.min(Math.max(0.5, timeMinutes.value), Math.max(0.6, (cs.value?.duration ?? 1) - 0.5)) } as const)
    : ({ by: 'temp', temp: atTemp.value } as const),
)

const previewPlan = computed(() =>
  seg.value ? insertHoldIntoSegment(plan.value, props.segmentId, position.value, Math.max(0.5, holdMinutes.value)) : plan.value,
)
const previewCompiled = computed(() => compilePlan(previewPlan.value))

const seamTemp = computed(() => {
  const pieces = previewPlan.value.segments
  const first = pieces.find((s) => s.id === props.segmentId)
  // 首段终点即接缝温度
  return first?.targetTemp ?? atTemp.value
})
const pieceDurations = computed(() => {
  const cps = previewCompiled.value.segments
  const idx = cps.findIndex((c) => c.seg.id === props.segmentId)
  if (idx < 0) return null
  return { first: cps[idx].duration, hold: cps[idx + 1]?.duration ?? holdMinutes.value, second: cps[idx + 2]?.duration ?? 0 }
})

const planColor = props.planId === 'A' ? 'var(--c-a)' : 'var(--c-b)'

function confirm() {
  applyInsert(props.planId, previewPlan.value, props.segmentId)
}
function cancel() {
  ui.insertDialog = null
}
</script>

<template>
  <div class="overlay" @click.self="cancel">
    <div class="modal narrow" :style="{ '--plan-color': planColor } as Record<string, string>">
      <div class="modal-head">
        <div>
          <h2>在第 {{ segIndex + 1 }} 段「{{ seg?.label || '未命名' }}」中间插入保温</h2>
          <p>新保温段会接在插入时刻的炉温上，原段自动拆成前后两段，温度曲线不断点。</p>
        </div>
        <button class="btn btn-icon modal-close" aria-label="关闭" @click="cancel">
          <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="dialog-form">
        <div class="form-row">
          <label>插入位置口径</label>
          <div class="control">
            <div class="radio-row">
              <button class="radio-chip" :class="{ active: positionBy === 'time' }" @click="positionBy = 'time'">
                按段内时间（分钟）
              </button>
              <button class="radio-chip" :class="{ active: positionBy === 'temp' }" @click="positionBy = 'temp'">
                按到达温度（℃）
              </button>
            </div>
          </div>
        </div>

        <div class="form-row" v-if="positionBy === 'time'">
          <label>距本段起点</label>
          <div class="control">
            <input v-model.number="timeMinutes" class="num-input" type="number" min="0.5" :max="Math.max(1, (cs?.duration ?? 1) - 0.5)" step="1" />
            <span class="field-hint">原段实际时长 {{ formatDuration(cs?.duration) }}；插入点比例决定前后两段时长。</span>
          </div>
        </div>

        <div class="form-row" v-else>
          <label>插入时温度</label>
          <div class="control">
            <input v-model.number="atTemp" class="num-input" type="number" min="0" max="1500" step="5" />
            <span class="field-hint">
              本段温度从 {{ formatNumber(cs?.tempIn ?? 0, 0) }}℃ 到 {{ seg?.targetTemp }}℃，该温度对应唯一时刻。
            </span>
          </div>
        </div>

        <div class="form-row">
          <label>保温时长</label>
          <div class="control">
            <input v-model.number="holdMinutes" class="num-input" type="number" min="0.5" max="600" step="5" />
            <span class="field-hint">新保温段按目标时间填写，温度固定为接缝温度。</span>
          </div>
        </div>

        <div class="card" style="padding: 12px 14px; background: var(--surface-2)">
          <div class="card-sub" style="margin-bottom: 6px">拆分预览（灰虚线=原段，彩线=拆分后）</div>
          <MiniCurve :candidate="previewCompiled" :original="originalCompiled" :color="planColor" />
          <div class="candidate-stats" style="margin-top: 8px">
            <span class="candidate-stat">接缝温度 {{ formatNumber(seamTemp, 0) }} ℃</span>
            <span class="candidate-stat">前段 {{ formatDuration(pieceDurations?.first) }}</span>
            <span class="candidate-stat">保温 {{ formatDuration(pieceDurations?.hold) }}</span>
            <span class="candidate-stat">后段 {{ formatDuration(pieceDurations?.second) }}</span>
          </div>
        </div>
      </div>

      <div class="modal-foot">
        <button class="btn" @click="cancel">取消</button>
        <button class="btn btn-primary" @click="confirm">确认插入并拆分</button>
      </div>
    </div>
  </div>
</template>

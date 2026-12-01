<script setup lang="ts">
// 分段时间表：所有字段可编辑；升降段支持「按目标时间 / 按每分钟变化量」两种口径，
// 改终点时就地提示哪一个派生项会跟着变；钟面锚点可编辑跨日时刻。
import { reactive } from 'vue'
import type { CompiledPlan, CompiledSegment, Segment, TimingMode, AnchorMode } from '../types'
import { updateSegment, changeSegmentKind } from '../store'
import { deriveTiming } from '../engine/schedule'
import { formatClock, formatDuration, formatNumber } from '../lib/clock'
import NumberField from './NumberField.vue'

const props = defineProps<{
  planId: 'A' | 'B'
  compiled: CompiledPlan
  selectedId: string | null
  hoverId: string | null
  pulseId: string | null
}>()

const emit = defineEmits<{
  select: [segmentId: string]
  hover: [segmentId: string | null]
  delete: [index: number]
  insert: [segmentId: string]
  append: [index: number]
}>()

// 输入过程中的临时值（只用于联动提示，失焦提交后进入 store 与历史）
const live = reactive<Record<string, Partial<{ targetTemp: number; minutes: number; rate: number }>>>({})

function onLive(segId: string, field: 'targetTemp' | 'minutes' | 'rate', v: number | null) {
  if (!live[segId]) live[segId] = {}
  if (v == null) delete live[segId][field]
  else live[segId][field] = v
}

function previewSeg(seg: Segment): Segment {
  const l = live[seg.id]
  return l ? ({ ...seg, ...l } as Segment) : seg
}

/** 目标温度被临时修改后，派生口径项的预览值。 */
function followHint(cs: CompiledSegment): string {
  const s = previewSeg(cs.seg)
  const { duration, signedRate } = deriveTiming(s, cs.tempIn)
  if (cs.seg.kind === 'hold') return `保温停在 ${formatNumber(s.targetTemp, 0)}℃，时长仍为 ${s.minutes} 分钟`
  if (s.timingMode === 'duration') {
    const r = Math.abs(s.targetTemp - cs.tempIn) / Math.max(s.minutes, 0.1)
    return `改终点 → 时长保持 ${s.minutes} 分，实际速率跟着变为 ${r.toFixed(2)} ℃/分（自动）`
  }
  return `改终点 → 速率保持 ${s.rate} ℃/分，时长跟着变为 ${duration.toFixed(1)} 分（自动）`
}

function derivedLine(cs: CompiledSegment): string {
  const s = cs.seg
  if (s.kind === 'hold') return `保温 ${s.minutes} 分 @ ${s.targetTemp}℃`
  if (s.timingMode === 'duration') return `实际速率 ${cs.effectiveRate.toFixed(2)} ℃/分`
  return `实际时长 ${cs.duration.toFixed(1)} 分`
}

function timeValue(clockMin: number): string {
  const within = ((Math.round(clockMin) % 1440) + 1440) % 1440
  return `${String(Math.floor(within / 60)).padStart(2, '0')}:${String(within % 60).padStart(2, '0')}`
}

function dayOffset(clockMin: number): number {
  return Math.min(3, Math.max(0, Math.floor(Math.round(clockMin) / 1440)))
}

function onClockTime(seg: Segment, e: Event) {
  const raw = (e.target as HTMLInputElement).value
  const [h, m] = raw.split(':').map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return
  updateSegment(props.planId, seg.id, { clockMin: dayOffset(seg.clockMin) * 1440 + h * 60 + m }, '修改固定钟面时刻')
}

function onClockDay(seg: Segment, e: Event) {
  const day = Number((e.target as HTMLSelectElement).value)
  const within = ((Math.round(seg.clockMin) % 1440) + 1440) % 1440
  updateSegment(props.planId, seg.id, { clockMin: day * 1440 + within }, '修改钟面跨日')
}

function switchTiming(cs: CompiledSegment, mode: TimingMode) {
  const s = cs.seg
  if (s.timingMode === mode || s.kind === 'hold') return
  if (mode === 'rate') {
    updateSegment(
      props.planId,
      s.id,
      { timingMode: 'rate', rate: Math.max(0.1, Math.round(Math.abs(cs.effectiveRate) * 100) / 100) },
      '把升降段口径切换为按速率填写',
    )
  } else {
    updateSegment(
      props.planId,
      s.id,
      { timingMode: 'duration', minutes: Math.max(0.1, Math.round(cs.duration * 10) / 10) },
      '把升降段口径切换为按目标时间填写',
    )
  }
}

function switchAnchor(cs: CompiledSegment, mode: AnchorMode) {
  const s = cs.seg
  if (s.anchorMode === mode) return
  if (mode === 'clock') {
    // 默认把锚点设在该段当前实际开始钟面，切换瞬间不制造冲突。
    updateSegment(props.planId, s.id, { anchorMode: 'clock', clockMin: Math.round(cs.clock0 / 5) * 5 }, '把本段改为固定钟面开始')
  } else {
    updateSegment(props.planId, s.id, { anchorMode: 'relative' }, '把本段改为接上一段')
  }
}

function waitOf(segId: string) {
  return props.compiled.items.find((i) => i.type === 'wait' && i.id === `wait_${segId}`)
}

function waitMinutes(segId: string): number | null {
  const w = waitOf(segId)
  return w && w.type === 'wait' ? w.t1 - w.t0 : null
}

function onLabelCommit(seg: Segment, e: Event) {
  const v = (e.target as HTMLInputElement).value.trim()
  if (v !== seg.label) updateSegment(props.planId, seg.id, { label: v }, '修改段名称')
}

const kindOptions = [
  { value: 'heat', label: '升温' },
  { value: 'hold', label: '保温' },
  { value: 'cool', label: '降温' },
] as const

const planStyle = { '--plan-color': props.planId === 'A' ? 'var(--c-a)' : 'var(--c-b)' } as Record<string, string>
</script>

<template>
  <div class="table-wrap" :style="planStyle">
    <table class="seg-table">
      <colgroup>
        <col class="col-idx" />
        <col class="col-name" />
        <col class="col-kind" />
        <col class="col-temp" />
        <col class="col-timing" />
        <col class="col-anchor" />
        <col class="col-clock" />
        <col class="col-status" />
        <col class="col-ops" />
      </colgroup>
      <thead>
        <tr>
          <th>#</th>
          <th>段名称</th>
          <th>类型</th>
          <th>目标温度<br />（℃）</th>
          <th>计时填写口径</th>
          <th>开始方式 / 锚点</th>
          <th>实际钟面区间</th>
          <th>状态</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="(cs, i) in compiled.segments"
          :key="cs.seg.id"
          :class="{
            'row-selected': selectedId === cs.seg.id,
            'row-focus-pulse': pulseId === cs.seg.id,
          }"
          :id="`seg-row-${cs.seg.id}`"
          @click="emit('select', cs.seg.id)"
          @mouseenter="emit('hover', cs.seg.id)"
          @mouseleave="emit('hover', null)"
        >
          <td>
            <span class="idx-cell">{{ i + 1 }}</span>
          </td>
          <td>
            <input
              class="text-input name-input"
              :value="cs.seg.label"
              aria-label="段名称"
              @change="onLabelCommit(cs.seg, $event)"
              @click.stop
            />
          </td>
          <td @click.stop>
            <select
              class="select"
              :value="cs.seg.kind"
              :aria-label="`第 ${i + 1} 段类型`"
              @change="changeSegmentKind(planId, cs.seg.id, ($event.target as HTMLSelectElement).value as Segment['kind'])"
            >
              <option v-for="o in kindOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
            <span class="badge" :class="`badge-${cs.seg.kind}`" style="margin-top: 4px">
              {{ cs.seg.kind === 'heat' ? '↗ 升温' : cs.seg.kind === 'hold' ? '— 保温' : '↘ 降温' }}
            </span>
          </td>
          <td @click.stop>
            <div class="cell-stack">
              <NumberField
                :model-value="cs.seg.targetTemp"
                :step="10"
                :min="0"
                :max="1500"
                aria-label="目标温度"
                @commit="(v) => updateSegment(planId, cs.seg.id, { targetTemp: v }, '修改目标温度')"
                @live="(v) => onLive(cs.seg.id, 'targetTemp', v)"
              />
              <div class="field-hint follow">{{ followHint(cs) }}</div>
            </div>
          </td>
          <td @click.stop>
            <div class="cell-stack">
              <template v-if="cs.seg.kind !== 'hold'">
                <select
                  class="select"
                  :value="cs.seg.timingMode"
                  aria-label="计时口径"
                  @change="switchTiming(cs, ($event.target as HTMLSelectElement).value as TimingMode)"
                >
                  <option value="duration">按目标时间（分钟）</option>
                  <option value="rate">按每分钟变化量（℃/分）</option>
                </select>
                <NumberField
                  v-if="cs.seg.timingMode === 'duration'"
                  :model-value="cs.seg.minutes"
                  :step="5"
                  :min="0.1"
                  :max="2000"
                  aria-label="目标时长分钟"
                  @commit="(v) => updateSegment(planId, cs.seg.id, { minutes: v }, '修改目标时长')"
                  @live="(v) => onLive(cs.seg.id, 'minutes', v)"
                />
                <NumberField
                  v-else
                  :model-value="cs.seg.rate"
                  :step="0.5"
                  :min="0.1"
                  :max="50"
                  aria-label="每分钟变化量"
                  @commit="(v) => updateSegment(planId, cs.seg.id, { rate: v }, '修改每分钟变化量')"
                  @live="(v) => onLive(cs.seg.id, 'rate', v)"
                />
                <div class="derived-line">
                  <span class="auto-tag">自动</span>{{ derivedLine(cs) }}
                </div>
              </template>
              <template v-else>
                <NumberField
                  :model-value="cs.seg.minutes"
                  :step="5"
                  :min="0.5"
                  :max="2000"
                  aria-label="保温时长分钟"
                  @commit="(v) => updateSegment(planId, cs.seg.id, { minutes: v }, '修改保温时长')"
                  @live="(v) => onLive(cs.seg.id, 'minutes', v)"
                />
                <div class="derived-line">
                  <span class="auto-tag">固定</span>保温段只有时长口径
                </div>
              </template>
            </div>
          </td>
          <td @click.stop>
            <div class="cell-stack">
              <select
                class="select"
                :value="cs.seg.anchorMode"
                aria-label="开始锚点"
                @change="switchAnchor(cs, ($event.target as HTMLSelectElement).value as AnchorMode)"
              >
                <option value="relative">接上一段完成后</option>
                <option value="clock">固定钟面开始</option>
              </select>
              <template v-if="cs.seg.anchorMode === 'clock'">
                <div style="display: flex; gap: 4px">
                  <input
                    class="time-input"
                    type="time"
                    :value="timeValue(cs.seg.clockMin)"
                    aria-label="固定钟面时刻"
                    @change="onClockTime(cs.seg, $event)"
                  />
                  <select
                    class="select"
                    style="width: 78px; flex: none"
                    :value="dayOffset(cs.seg.clockMin)"
                    aria-label="跨日"
                    @change="onClockDay(cs.seg, $event)"
                  >
                    <option :value="0">当天</option>
                    <option :value="1">次日</option>
                    <option :value="2">第3天</option>
                    <option :value="3">第4天</option>
                  </select>
                </div>
                <div v-if="cs.issues.some((c) => c.kind === 'clock-overrun')" class="field-hint" style="color: var(--critical); font-weight: 700">
                  ⚠ 越过 {{ formatClock(cs.seg.clockMin) }} 锚点
                </div>
                <div v-else-if="waitMinutes(cs.seg.id) != null" class="field-hint" style="color: var(--good-text)">
                  前段提前完成，等待 {{ formatDuration(waitMinutes(cs.seg.id) ?? 0) }} 后准点开始
                </div>
                <div v-else class="field-hint">准点 {{ formatClock(cs.seg.clockMin) }} 开始</div>
              </template>
              <div v-else class="field-hint">前段结束即开始，改动会向后传递</div>
            </div>
          </td>
          <td>
            <div class="clock-range" :class="{ 'clock-conflict': cs.issues.some((c) => c.severity === 'error') }">
              <span>{{ formatClock(cs.clock0) }}</span>
              <span class="clock-end">↓ {{ formatClock(cs.clock1) }}（{{ formatDuration(cs.duration) }}）</span>
            </div>
          </td>
          <td @click.stop>
            <div v-if="cs.issues.length" class="cell-stack">
              <span
                v-for="(iss, ii) in cs.issues.slice(0, 2)"
                :key="iss.id"
                class="badge"
                :class="iss.severity === 'error' ? 'badge-error' : 'badge-warn'"
                :title="iss.message"
              >
                {{ iss.severity === 'error' ? '⚠' : '!' }} {{ iss.kind === 'clock-overrun' ? '钟面冲突' : iss.kind === 'temp-break' ? '温度断裂' : iss.kind === 'direction' ? '方向不符' : iss.kind === 'zero-duration' ? '零时长' : '钟面异常' }}
                <template v-if="ii === 0"></template>
              </span>
            </div>
            <span v-else class="badge badge-ok">✓ 正常</span>
          </td>
          <td @click.stop>
            <div class="op-btns">
              <button
                class="icon-btn"
                title="在本段中间插入保温（自动接上当时温度）"
                aria-label="在本段中间插入保温"
                @click="emit('insert', cs.seg.id)"
              >
                <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
              <button
                class="icon-btn"
                title="在本段之后追加一段"
                aria-label="在本段之后追加段"
                @click="emit('append', i)"
              >
                <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 3v18M3 12h18" stroke-dasharray="3 3" />
                </svg>
              </button>
              <button
                class="icon-btn danger"
                title="删除本段（中段会预览衔接方案）"
                aria-label="删除本段"
                @click="emit('delete', i)"
              >
                <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                  <path d="M10 11v6M14 11v6" />
                </svg>
              </button>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<script setup lang="ts">
// 双计划对照：同一起点 / 进入冷却时刻对齐；共享游标分别读两份计划的
// 当前段与温度；超出某份计划范围时该侧明确留空。
import { computed, ref } from 'vue'
import { state, jumpToProblem } from '../store'
import { compilePlan, alignmentOffset, lookupAt } from '../engine/schedule'
import { formatClock, formatAligned, formatNumber } from '../lib/clock'
import CompareChart from '../components/CompareChart.vue'

const planA = computed(() => state.plans.find((p) => p.id === 'A')!)
const planB = computed(() => state.plans.find((p) => p.id === 'B')!)
const cpA = computed(() => compilePlan(planA.value))
const cpB = computed(() => compilePlan(planB.value))

const cursorU = ref<number | null>(null)

const offA = computed(() => alignmentOffset(cpA.value, state.alignment))
const offB = computed(() => alignmentOffset(cpB.value, state.alignment))
const coolingMissing = computed(() => state.alignment === 'cooling' && (offA.value === null || offB.value === null))

const sliderMin = computed(() => Math.min(offA.value ?? 0, offB.value ?? 0))
const sliderMax = computed(() =>
  Math.max(cpA.value.totalMin - (offA.value ?? 0), cpB.value.totalMin - (offB.value ?? 0)),
)

function setAlignment(mode: 'start' | 'cooling') {
  state.alignment = mode
  cursorU.value = null
}

interface SideReadout {
  inRange: boolean
  clockMin: number
  temp: number
  segIndex: number | null
  kind: string | null
  label: string
  isWait: boolean
  waitUntil?: number
  rate: number
  clock0?: number
  clock1?: number
}

function readout(cp: typeof cpA.value, off: number | null): SideReadout | null {
  if (cursorU.value == null || off == null) return null
  const t = cursorU.value + off
  if (t < -1e-6 || t > cp.totalMin + 1e-6) {
    return { inRange: false, clockMin: cp.plan.startClockMin + t, temp: NaN, segIndex: null, kind: null, label: '', isWait: false, rate: 0 }
  }
  const r = lookupAt(cp, t)
  if (r.item?.type === 'wait') {
    return {
      inRange: true,
      clockMin: r.clockMin,
      temp: r.temp,
      segIndex: null,
      kind: 'wait',
      label: '钟面锚点等待',
      isWait: true,
      waitUntil: r.item.clockMin,
      rate: 0,
    }
  }
  if (r.segment) {
    return {
      inRange: true,
      clockMin: r.clockMin,
      temp: r.temp,
      segIndex: r.segment.index,
      kind: r.segment.seg.kind,
      label: r.segment.seg.label || '未命名段',
      isWait: false,
      rate: r.segment.effectiveRate,
      clock0: r.segment.clock0,
      clock1: r.segment.clock1,
    }
  }
  return { inRange: false, clockMin: r.clockMin, temp: NaN, segIndex: null, kind: null, label: '', isWait: false, rate: 0 }
}

const roA = computed(() => readout(cpA.value, offA.value))
const roB = computed(() => readout(cpB.value, offB.value))

const kindText = (k: string | null) => (k === 'heat' ? '升温段' : k === 'hold' ? '保温段' : k === 'cool' ? '降温段' : '')

function onProblem(planId: 'A' | 'B', segmentId: string) {
  jumpToProblem(planId, segmentId)
}

function onSlider(e: Event) {
  cursorU.value = Number((e.target as HTMLInputElement).value)
}
</script>

<template>
  <div class="view">
    <div class="card">
      <div class="card-head" style="margin-bottom: 10px">
        <h2 class="card-title">两份计划对照</h2>
        <div class="align-segmented" rolegroup="radiogroup" aria-label="对齐方式">
          <button class="seg-btn" :class="{ active: state.alignment === 'start' }" @click="setAlignment('start')">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 12h16M4 6h16M4 18h10" /></svg>
            按同一起点对齐
          </button>
          <button class="seg-btn" :class="{ active: state.alignment === 'cooling' }" @click="setAlignment('cooling')">
            <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v6M12 22a7 7 0 0 0 7-7c0-4-3-6-7-11-4 5-7 7-7 11a7 7 0 0 0 7 7z" /></svg>
            按进入冷却对齐
          </button>
        </div>
        <div class="spacer"></div>
        <div class="chart-legend">
          <span class="legend-item"><span class="legend-swatch" style="background: var(--c-a)"></span>计划 A · {{ planA.name.replace('示例一 · ', '') }}</span>
          <span class="legend-item"><span class="legend-swatch dashed" style="color: var(--c-b)"></span>计划 B · {{ planB.name.replace('示例二 · ', '') }}</span>
        </div>
      </div>

      <div class="align-explain">
        <svg class="icon-lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="flex: none; color: var(--brand)">
          <circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" />
        </svg>
        <span>
          <b>{{ state.alignment === 'start' ? '同一起点对齐：' : '冷却锚点对齐：' }}</b>
          {{ state.alignment === 'start'
            ? '两条曲线的 T=0 都是各自开窑时刻（A 为 19:00、B 为 20:00），横轴是经过分钟；钟面读数仍分别按各自起点换算。'
            : '把每份计划第一个降温段的起点对齐到 u=0：比较的是「冷却前历程长度」和「冷却曲线形状」；A 的冷却从次日 06:15 开始，B 从 23:50 开始。' }}
          移动图上游标（或拖下方滑块），下方两张卡片分别读取两份计划在该对齐时刻的当前段与温度；游标超出某份计划范围时，该侧明确留空。
        </span>
      </div>

      <div v-if="coolingMissing" class="empty-state" style="margin-top: 12px">
        有一份计划还没有「降温」段，无法按进入冷却对齐。请先切回「同一起点对齐」，或到编辑页给该计划添加降温段。
        <div style="margin-top: 10px"><button class="btn btn-sm btn-primary" @click="setAlignment('start')">改用起点对齐</button></div>
      </div>

      <CompareChart
        v-else
        :plan-a="cpA"
        :plan-b="cpB"
        :alignment="state.alignment"
        :cursor-u="cursorU"
        @update:cursor-u="(u) => (cursorU = u)"
        @problem="onProblem"
      />

      <div class="cursor-slider-row">
        <span class="card-sub">游标</span>
        <input
          type="range"
          :min="sliderMin"
          :max="sliderMax"
          :step="1"
          :value="cursorU ?? 0"
          aria-label="对照游标"
          @input="onSlider"
        />
        <span class="cursor-coord">{{ cursorU == null ? '移动曲线或拖动滑块' : formatAligned(cursorU, state.alignment) }}</span>
        <button class="btn btn-sm" @click="cursorU = null">清除游标</button>
      </div>
    </div>

    <div class="readout-grid">
      <div class="readout-card" :class="{ 'out-of-range': roA && !roA.inRange }" :style="{ '--plan-color': 'var(--c-a)' } as Record<string, string>">
        <div class="ro-head">
          <span class="dot" style="width: 11px; height: 11px; border-radius: 50%; background: var(--c-a); display: inline-block"></span>
          计划 A · {{ planA.name }}
          <span v-if="cpA.conflicts.length" class="badge badge-error" style="margin-left: auto">⚠ {{ cpA.conflicts.length }}</span>
        </div>
        <template v-if="roA == null">
          <div class="ro-blank">把游标移到曲线上，读取计划 A 的当前段与温度</div>
        </template>
        <template v-else-if="!roA.inRange">
          <div class="ro-blank">
            游标 u={{ Math.round(cursorU ?? 0) }} 已超出计划 A 的范围<br />
            （A 覆盖对齐坐标 {{ Math.round(-(offA ?? 0)) }} ～ {{ Math.round(cpA.totalMin - (offA ?? 0)) }} 分）<br />
            <b>该侧留空，不做外推</b>
          </div>
        </template>
        <template v-else>
          <div class="ro-temp">{{ formatNumber(roA.temp, 0) }}<span class="unit">℃</span></div>
          <div class="ro-meta">
            <span>钟面：<b>{{ formatClock(roA.clockMin) }}</b></span>
            <span v-if="roA.isWait">当前：{{ roA.label }}（保持 {{ formatNumber(roA.temp, 0) }}℃，等到 {{ formatClock(roA.waitUntil) }}）</span>
            <span v-else>当前段：第 {{ (roA.segIndex ?? 0) + 1 }} 段 · {{ kindText(roA.kind) }}「{{ roA.label }}」</span>
            <span v-if="!roA.isWait && roA.clock0 != null">本段钟面 {{ formatClock(roA.clock0) }} – {{ formatClock(roA.clock1) }} ｜ 速率 {{ roA.rate.toFixed(2) }} ℃/分</span>
          </div>
        </template>
      </div>

      <div class="readout-card" :class="{ 'out-of-range': roB && !roB.inRange }" :style="{ '--plan-color': 'var(--c-b)' } as Record<string, string>">
        <div class="ro-head">
          <span class="dot" style="width: 11px; height: 11px; border-radius: 50%; background: var(--c-b); display: inline-block"></span>
          计划 B · {{ planB.name }}
          <span v-if="cpB.conflicts.length" class="badge badge-error" style="margin-left: auto">⚠ {{ cpB.conflicts.length }}</span>
        </div>
        <template v-if="roB == null">
          <div class="ro-blank">把游标移到曲线上，读取计划 B 的当前段与温度</div>
        </template>
        <template v-else-if="!roB.inRange">
          <div class="ro-blank">
            游标 u={{ Math.round(cursorU ?? 0) }} 已超出计划 B 的范围<br />
            （B 覆盖对齐坐标 {{ Math.round(-(offB ?? 0)) }} ～ {{ Math.round(cpB.totalMin - (offB ?? 0)) }} 分）<br />
            <b>该侧留空，不做外推</b>
          </div>
        </template>
        <template v-else>
          <div class="ro-temp">{{ formatNumber(roB.temp, 0) }}<span class="unit">℃</span></div>
          <div class="ro-meta">
            <span>钟面：<b>{{ formatClock(roB.clockMin) }}</b></span>
            <span v-if="roB.isWait">当前：{{ roB.label }}（保持 {{ formatNumber(roB.temp, 0) }}℃，等到 {{ formatClock(roB.waitUntil) }}）</span>
            <span v-else>当前段：第 {{ (roB.segIndex ?? 0) + 1 }} 段 · {{ kindText(roB.kind) }}「{{ roB.label }}」</span>
            <span v-if="!roB.isWait && roB.clock0 != null">本段钟面 {{ formatClock(roB.clock0) }} – {{ formatClock(roB.clock1) }} ｜ 速率 {{ roB.rate.toFixed(2) }} ℃/分</span>
          </div>
        </template>
      </div>
    </div>

    <div class="card">
      <h3 class="card-title" style="margin-bottom: 8px">对照要点</h3>
      <div class="impact-notes">
        <div class="impact-note"><span class="n-dot" style="background: var(--c-a)"></span><span>计划 A 跨午夜：19:00 起步，两个固定钟面保温（23:30、次日 05:30）前都留有等待余量，整条计划次日 11:47 左右结束。</span></div>
        <div class="impact-note"><span class="n-dot" style="background: var(--c-b)"></span><span>计划 B 存在 21:30 锚点冲突：b3 填了 75 分钟，把定点保温顶到 21:50。图中红色虚线即被越过的固定时刻，点击可直接跳到 B 的问题行修改。</span></div>
        <div class="impact-note"><span class="n-dot"></span><span>切换对齐方式后游标会清空；对齐坐标下两份计划的范围轨道画在图底部，游标移出任一轨道时，对应读数卡显示「超出范围」。</span></div>
      </div>
    </div>
  </div>
</template>

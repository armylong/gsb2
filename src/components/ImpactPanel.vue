<script setup lang="ts">
// 「本次改动影响」面板：把编辑前快照与当前计划按段 id 对比，
// 用钟面偏移分类解释「整体推迟」与「只有一段变长 / 被余量吸收」。
import { computed } from 'vue'
import type { Plan } from '../types'
import { diffPlans, explainImpact } from '../engine/schedule'
import { formatClock, formatDuration } from '../lib/clock'

const props = defineProps<{
  prevPlan: Plan | null
  currentPlan: Plan
  editedId?: string | null
}>()

const rows = computed(() => (props.prevPlan ? diffPlans(props.prevPlan, props.currentPlan) : []))
const notes = computed(() => explainImpact(rows.value, props.editedId))

function shiftClass(shift: number, anchor: string): string {
  if (Math.abs(shift) < 0.05) return 'zero'
  return anchor === 'clock' ? 'pin' : 'push'
}
</script>

<template>
  <div class="card">
    <div class="card-head" style="margin-bottom: 6px">
      <h3 class="card-title">
        <svg class="icon-lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 3v18h18" />
          <path d="M7 14l4-4 3 3 5-6" />
        </svg>
        改动影响推演
      </h3>
    </div>

    <template v-if="prevPlan">
      <p class="card-sub" style="margin: 0 0 6px">
        对比上一版快照（撤销可回到该版本），按段追踪实际钟面：
      </p>
      <div class="impact-list">
        <div v-for="r in rows" :key="r.segmentId" class="impact-row" :title="`入口温度 ${r.prevTempIn}℃ → ${r.nextTempIn}℃`">
          <span class="ir-name">{{ r.index + 1 }}. {{ r.label }}</span>
          <span class="card-sub" style="font-size: 11px">
            {{ r.prevClock0 != null ? formatClock(r.prevClock0) : '—' }} → {{ formatClock(r.nextClock0) }}
          </span>
          <span class="ir-shift" :class="shiftClass(r.clockShiftMin, r.anchorMode)">
            {{ Math.abs(r.clockShiftMin) < 0.05 ? '钟面不动' : `${r.clockShiftMin > 0 ? '+' : ''}${Math.round(r.clockShiftMin)}分` }}
          </span>
        </div>
      </div>
      <div class="impact-notes">
        <div v-for="(n, i) in notes" :key="i" class="impact-note">
          <span class="n-dot"></span>
          <span>{{ n }}</span>
        </div>
      </div>
      <p class="card-sub" style="margin: 10px 0 0">
        时长变化：被改段 {{ formatDuration(rows.find((r) => r.segmentId === editedId)?.durationDelta ?? 0) }}
        （正数为变长）。
      </p>
    </template>

    <template v-else>
      <div class="impact-notes">
        <div class="impact-note">
          <span class="n-dot"></span>
          <span>在这里改任意一段的温度、时长或速率，面板会立刻对比上一版，标出哪些后续段整体顺延。</span>
        </div>
        <div class="impact-note">
          <span class="n-dot" style="background: var(--good-text)"></span>
          <span><b>整体推迟：</b>被改段后面全是「接上一段」的相对段时，改动会沿着链条向后传递。</span>
        </div>
        <div class="impact-note">
          <span class="n-dot" style="background: var(--c-b)"></span>
          <span><b>只有这一段变长：</b>后面有「固定钟面」段且锚点前留有等待余量时，多出的时间被等待吸收，钟面时刻不变；余量吃光后就会报冲突。</span>
        </div>
      </div>
    </template>
  </div>
</template>

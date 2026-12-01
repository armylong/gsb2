<script setup lang="ts">
// 删除中段段时的衔接预览对话框：三种候选方案各给迷你曲线与统计，用户选定后才提交。
import { computed, ref } from 'vue'
import type { ReconnectCandidate } from '../types'
import { getPlan, applyReconnectCandidate, ui } from '../store'
import { buildDeleteCandidates, compilePlan } from '../engine/schedule'
import MiniCurve from './MiniCurve.vue'

const props = defineProps<{ planId: 'A' | 'B'; index: number }>()

const plan = computed(() => getPlan(props.planId))
const original = computed(() => compilePlan(plan.value))
const candidates = computed<ReconnectCandidate[]>(() => buildDeleteCandidates(plan.value, props.index))
const chosenKey = ref<string | null>(null)

const planColor = props.planId === 'A' ? 'var(--c-a)' : 'var(--c-b)'
const removedSeg = computed(() => plan.value.segments[props.index])

function choose(c: ReconnectCandidate) {
  chosenKey.value = c.key
}

function confirm() {
  const c = candidates.value.find((x) => x.key === chosenKey.value)
  if (!c) return
  const survivingId = c.plan.segments[props.index]?.id ?? plan.value.segments[props.index + 1]?.id ?? ''
  applyReconnectCandidate(props.planId, c.plan, c.title, survivingId, props.index)
}

function cancel() {
  ui.deleteDialog = null
}
</script>

<template>
  <div class="overlay" @click.self="cancel">
    <div class="modal" :style="{ '--plan-color': planColor } as Record<string, string>">
      <div class="modal-head">
        <div>
          <h2>删除第 {{ index + 1 }} 段「{{ removedSeg?.label || '未命名' }}」· 衔接预览</h2>
          <p>
            删掉这一段后，前后温度/时间的接法有几种不同结果。下图灰色虚线是原计划，彩色实线是该方案；
            点选一张卡片，确认后才会写入（可撤销）。
          </p>
        </div>
        <button class="btn btn-icon modal-close" aria-label="关闭" @click="cancel">
          <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="candidate-grid">
        <button
          v-for="c in candidates"
          :key="c.key"
          class="candidate-card"
          :class="{ chosen: chosenKey === c.key }"
          @click="choose(c)"
        >
          <div class="candidate-title">
            <span
              style="width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--border-strong); display: inline-grid; place-items: center; flex: none"
              :style="chosenKey === c.key ? { borderColor: planColor } : {}"
            >
              <span v-if="chosenKey === c.key" style="width: 8px; height: 8px; border-radius: 50%; background: planColor" />
            </span>
            {{ c.title }}
          </div>
          <MiniCurve :candidate="c.compiled" :original="original" :color="planColor" />
          <div class="candidate-desc">{{ c.description }}</div>
          <div class="candidate-stats">
            <span class="candidate-stat">下游钟面最大偏移 {{ c.maxDownstreamShift > 0 ? `+${c.maxDownstreamShift} 分` : '0 分' }}</span>
            <span class="candidate-stat" :class="{ bad: c.hasConflict }">
              {{ c.hasConflict ? `仍有 ${c.compiled.conflicts.length} 处冲突` : '时间轴闭合' }}
            </span>
          </div>
          <div class="card-sub" style="font-size: 11px">处理：{{ c.mutationNote }}</div>
          <span class="btn btn-sm" :class="chosenKey === c.key ? 'btn-primary' : ''" style="justify-content: center">
            {{ chosenKey === c.key ? '✓ 已选中此方案' : '预览并选择此方案' }}
          </span>
        </button>
      </div>

      <div class="modal-foot">
        <button class="btn" @click="cancel">取消（不删除）</button>
        <button class="btn btn-primary" :disabled="!chosenKey" @click="confirm">
          采用所选衔接方案并删除
        </button>
      </div>
    </div>
  </div>
</template>

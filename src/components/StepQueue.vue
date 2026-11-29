<script setup lang="ts">
/**
 * 试走队列：用真实柜子状态做纯模拟，不改柜子。
 * - ok 绿 / blocked 红（列出差什么）/ implicated 紫（写明被第几步牵连）/ skipped 灰
 * - 备注挂在步骤 uid 上，上下重排自动跟随
 */
import { computed } from 'vue'
import { ACTION_LABEL } from '../engine/engine'
import type { CabinetDef, SimulationResult } from '../engine/types'

const props = defineProps<{
  cabinet: CabinetDef
  simulation: SimulationResult
}>()

const emit = defineEmits<{
  (e: 'move', index: number, delta: number): void
  (e: 'remove', index: number): void
  (e: 'note', index: number, note: string): void
  (e: 'select-part', partId: string): void
}>()

const STATUS_TEXT = {
  ok: '可做',
  blocked: '卡住',
  implicated: '被牵连',
  'skipped-state': '状态多余',
} as const

function partName(partId: string) {
  return props.cabinet.parts.find((p) => p.id === partId)?.name ?? partId
}

function routeLabel(partId: string, routeId?: string) {
  if (!routeId) return ''
  const part = props.cabinet.parts.find((p) => p.id === partId)
  const r = part?.removalRoutes
    .concat(part.installRoutes)
    .find((x) => x.id === routeId)
  return r?.label ?? ''
}

const summary = computed(() => {
  const blocked = props.simulation.steps.filter((s) => s.status === 'blocked').length
  const implicated = props.simulation.steps.filter((s) => s.status === 'implicated').length
  if (blocked === 0 && implicated === 0) return '整串都能走通'
  return `卡住 ${blocked} 步，牵连 ${implicated} 步`
})
</script>

<template>
  <div class="panel">
    <h2>动作试走队列 <span class="muted">（模拟执行，不动真实柜子）</span></h2>
    <p class="muted" style="margin-top: 0">{{ summary }} · 与卡点无关的步骤仍单独判定是否可做</p>

    <p v-if="simulation.steps.length === 0" class="muted">
      还没有排队动作。在左侧选中部件后点「排入试走队列」，可以故意排一条走不通的路线试试。
    </p>

    <div
      v-for="s in simulation.steps"
      :key="s.uid"
      class="queue-step"
      :class="s.status"
    >
      <div class="step-head">
        <span class="step-no">{{ s.index + 1 }}.</span>
        <span class="step-tag" :class="s.status">{{ STATUS_TEXT[s.status] }}</span>
        <strong>【{{ ACTION_LABEL[s.kind] }}】</strong>
        <a href="#" @click.prevent="emit('select-part', s.partId)">{{ partName(s.partId) }}</a>
        <span v-if="routeLabel(s.partId, s.routeId)" class="muted">
          路线：{{ routeLabel(s.partId, s.routeId) }}
        </span>
        <span class="step-actions">
          <button class="small ghost" :disabled="s.index === 0" @click="emit('move', s.index, -1)">↑</button>
          <button
            class="small ghost"
            :disabled="s.index === simulation.steps.length - 1"
            @click="emit('move', s.index, 1)"
          >
            ↓
          </button>
          <button class="small danger" @click="emit('remove', s.index)">删</button>
        </span>
      </div>

      <div v-if="s.status === 'blocked'">
        <ul class="tight">
          <li v-for="(m, i) in s.missing" :key="i" class="">{{ m }}</li>
        </ul>
      </div>
      <div v-else-if="s.status === 'implicated'" class="alert info" style="margin: 6px 0 0">
        {{ s.detail }}
      </div>
      <div v-else-if="s.status === 'skipped-state'" class="muted" style="margin-top: 4px">{{ s.detail }}</div>

      <div v-for="(w, i) in s.warnings" :key="i" class="alert warn" style="margin: 6px 0 0">
        {{ w }}
      </div>

      <textarea
        :value="s.note ?? ''"
        placeholder="检查备注（跟着这一步走，重排不丢）"
        @input="emit('note', s.index, ($event.target as HTMLTextAreaElement).value)"
      ></textarea>
    </div>
  </div>
</template>

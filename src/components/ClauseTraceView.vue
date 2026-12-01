<script setup lang="ts">
import type { ClauseTrace } from '../types'
import { money } from '../engine/time'

const props = defineProps<{ clause: ClauseTrace }>()

const outcomeMeta: Record<ClauseTrace['outcome'], { label: string; cls: string }> = {
  applied: { label: '条款生效', cls: 'badge-green' },
  denied: { label: '条件未满足', cls: 'badge-red' },
  info: { label: '规则说明', cls: 'badge-gray' }
}

function iconClass(passed: boolean | null): string {
  if (passed === true) return 'pass'
  if (passed === false) return 'fail'
  return 'na'
}
function iconText(passed: boolean | null): string {
  if (passed === true) return '✓'
  if (passed === false) return '✗'
  return '–'
}
void props
</script>

<template>
  <div class="clause" :class="clause.outcome">
    <div class="clause-head">
      <span>{{ clause.title }}</span>
      <span class="badge" :class="outcomeMeta[clause.outcome].cls">{{ outcomeMeta[clause.outcome].label }}</span>
      <span
        v-if="clause.amountEffect !== 0"
        class="c-effect"
        :style="{ color: clause.amountEffect < 0 ? 'var(--green)' : 'var(--red)' }"
      >
        {{ clause.amountEffect < 0 ? '−' : '+' }}¥{{ money(Math.abs(clause.amountEffect)) }}
      </span>
    </div>
    <div class="clause-summary">{{ clause.summary }}</div>
    <div class="check-list">
      <div v-for="check in clause.checks" :key="check.key" class="check-row">
        <span class="check-icon" :class="iconClass(check.passed)">{{ iconText(check.passed) }}</span>
        <div>
          <div class="check-label">{{ check.label }}</div>
          <div class="check-detail">{{ check.detail }}</div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { ShowTransition, TransitionPlan } from '../engine/types'

const props = defineProps<{
  transition: ShowTransition
  plan: TransitionPlan
}>()

const emit = defineEmits<{ (e: 'hover', id: string | null): void }>()

const phases = computed(() => [
  { key: 'from', label: props.transition.fromPhase === 'pre' ? '入场' : '出场', plan: props.plan.from },
  { key: 'to', label: props.transition.toPhase === 'pre' ? '入场' : '出场', plan: props.plan.to },
])
</script>

<template>
  <div class="timeline">
    <div class="timeline__rail">
      <div class="timeline__end" v-for="ph in phases" :key="ph.key">
        <span class="eyebrow">{{ ph.label }}</span>
        <span class="timeline__count">{{ ph.plan.items.length }} 件</span>
      </div>
    </div>

    <div class="steps">
      <div v-if="!props.plan.sequence.length" class="steps__empty muted">
        两套一致，不需要动作。
      </div>
      <div
        v-for="s in props.plan.sequence"
        :key="`${s.action}-${s.item.id}-${s.order}`"
        class="step"
        :class="[`step--${s.action}`, { 'step--temp': s.temp }]"
        @mouseenter="emit('hover', s.item.id)"
        @mouseleave="emit('hover', null)"
      >
        <span class="step__order">{{ s.order }}</span>
        <span class="step__icon">{{ s.action === 'add' ? '＋' : '－' }}</span>
        <span class="swatch" :style="{ background: s.item.color }" aria-hidden="true" />
        <span class="step__body">
          <span class="step__name">{{ s.item.name }}</span>
          <span class="step__detail">{{ s.detail }}</span>
        </span>
        <span class="step__cost">{{ s.cost }}步</span>
        <span v-if="s.temp" class="step__temp">临时</span>
      </div>
    </div>

    <div class="timeline__foot">
      <span class="chip chip--teal">{{ props.plan.sequence.length }} 个动作 · 共 {{ props.plan.actions }} 步</span>
      <span v-if="props.plan.actionDelta" class="chip chip--gold">
        替用品 {{ props.plan.actionDelta > 0 ? '+' : '' }}{{ props.plan.actionDelta }} 步
      </span>
      <span class="chip chip--muted">保留 {{ props.plan.kept.length }} 件</span>
      <span class="chip chip--muted">临时让位 {{ props.plan.temporary.length }} 件</span>
      <span v-if="!props.plan.feasible" class="chip chip--danger">不可行</span>
    </div>

    <div v-if="props.plan.problems.length" class="problems">
      <p class="eyebrow">问题</p>
      <ul>
        <li
          v-for="(p, i) in props.plan.problems"
          :key="i"
          :class="{ 'problems__hard': ['locked', 'sequence', 'self-conflict', 'blocked'].includes(p.code) }"
        >
          <span class="chip" :class="['locked', 'sequence', 'self-conflict', 'blocked'].includes(p.code) ? 'chip--danger' : 'chip--gold'">
            {{ p.code }}
          </span>
          <span>{{ p.message }}</span>
        </li>
      </ul>
    </div>

    <div v-if="props.plan.notes.length" class="notes">
      <p class="eyebrow">说明</p>
      <p v-for="(n, i) in props.plan.notes" :key="i" class="notes__line">{{ n }}</p>
    </div>
  </div>
</template>

<style scoped>
.timeline {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.timeline__rail {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0 2px;
}

.timeline__end {
  display: flex;
  align-items: center;
  gap: 8px;
}

.timeline__count {
  font-size: 11.5px;
  color: var(--ink-faint);
}

.steps {
  display: flex;
  flex-direction: column;
  gap: 1px;
  border-left: 2px solid var(--line);
  margin-left: 14px;
  padding-left: 12px;
}

.steps__empty {
  font-size: 12.5px;
  padding: 10px 0;
}

.step {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 8px;
  border-radius: 7px;
  background: transparent;
  position: relative;
  transition: background 0.15s;
}

.step:hover {
  background: rgba(217, 205, 186, 0.18);
}

.step::before {
  content: '';
  position: absolute;
  left: -18px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  border: 1.5px solid var(--line);
  background: var(--paper);
}

.step--add::before {
  border-color: var(--teal);
}

.step--remove::before {
  border-color: var(--accent);
}

.step__order {
  font-size: 10.5px;
  color: var(--ink-faint);
  width: 16px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.step__icon {
  font-size: 13px;
  width: 14px;
  text-align: center;
}

.step--add .step__icon {
  color: var(--teal);
}

.step--remove .step__icon {
  color: var(--accent);
}

.step__body {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.step__name {
  font-size: 13px;
}

.step__detail {
  font-size: 11px;
  color: var(--ink-faint);
  line-height: 1.5;
}

.step__cost {
  font-size: 10.5px;
  color: var(--ink-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.step__temp {
  font-size: 9.5px;
  color: #7c611f;
  background: var(--gold-soft);
  border: 1px solid #ddcd9e;
  border-radius: 999px;
  padding: 0 6px;
}

.step--temp {
  background: rgba(242, 232, 207, 0.35);
}

.timeline__foot {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}

.problems ul,
.notes {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.problems ul li {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--ink-soft);
  line-height: 1.6;
}

.notes__line {
  font-size: 12px;
  color: var(--ink-soft);
  line-height: 1.65;
}

.problems,
.notes {
  border-top: 1px dashed var(--line-soft);
  padding-top: 9px;
}
</style>

<script setup lang="ts">
import { computed } from 'vue'
import Icon from './Icon.vue'
import { store } from '../store/doc'
import { exitDrill, getDrill, restartDrill } from '../practice/drills'

const drill = computed(() => (store.practice ? getDrill(store.practice.drillId) : null))
const runtime = computed(() => store.practice)

function stepState(i: number): 'done' | 'active' | 'pending' {
  const p = runtime.value
  if (!p) return 'pending'
  if (p.phase === 'success' || i < p.stepIndex) return 'done'
  if (i === p.stepIndex) return 'active'
  return 'pending'
}
</script>

<template>
  <div v-if="runtime && drill" class="practice-bar" :class="{ 'practice-bar--success': runtime.phase === 'success' }">
    <div class="pb-head">
      <span class="pb-icon">
        <Icon :name="runtime.phase === 'success' ? 'circle-check' : 'target'" :size="18" />
      </span>
      <div class="pb-title-block">
        <p class="pb-eyebrow">
          {{ runtime.phase === 'success' ? '练习完成' : '引导练习' }}
        </p>
        <h3>{{ drill.title }}</h3>
        <p class="pb-goal">{{ drill.goal }}</p>
      </div>
      <div class="pb-actions">
        <button type="button" class="pb-btn" @click="restartDrill">
          <Icon name="reset" :size="14" /> 再练一次
        </button>
        <button type="button" class="pb-btn pb-btn--ghost" @click="exitDrill">
          退出练习 <Icon name="close" :size="13" />
        </button>
      </div>
    </div>

    <div v-if="runtime.phase === 'running'" class="pb-steps">
      <div
        v-for="(step, i) in drill.steps"
        :key="step.title"
        class="pb-step"
        :class="[`pb-step--${stepState(i)}`, { 'step-current': stepState(i) === 'active' }]"
      >
        <span class="pb-step__dot">
          <Icon v-if="stepState(i) === 'done'" name="check" :size="12" :stroke-width="2.8" />
          <template v-else>{{ i + 1 }}</template>
        </span>
        <div class="pb-step__body">
          <p class="pb-step__title">{{ step.title }}</p>
          <p v-if="stepState(i) === 'active' || stepState(i) === 'done'" class="pb-step__detail">
            {{ step.detail }}
          </p>
        </div>
      </div>
    </div>

    <div v-if="runtime.blockedMessage && runtime.phase === 'running'" class="pb-rule">
      <Icon name="ban" :size="15" />
      <p>{{ runtime.blockedMessage }}</p>
    </div>

    <div v-if="runtime.phase === 'success'" class="pb-success">
      <Icon name="spark" :size="16" />
      <p>
        你已经完成本练习的关键动作。可以继续在目录里调整，或用「再练一次」回到初始场景；
        所有调整仍可在顶部「撤销 / 对比」中核对。
      </p>
    </div>
  </div>
</template>

<style scoped>
.practice-bar {
  margin: 12px 16px 0;
  border-radius: var(--radius);
  border: 1px solid #f0d2a8;
  background: linear-gradient(180deg, #fffaf1 0%, #fdf3e2 100%);
  box-shadow: var(--shadow-sm);
  padding: 12px 16px;
}

.practice-bar--success {
  border-color: #aed8c0;
  background: linear-gradient(180deg, #f4fbf6 0%, #e9f6ee 100%);
}

.pb-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.pb-icon {
  width: 38px;
  height: 38px;
  border-radius: 11px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--accent);
  color: #fff;
}

.practice-bar--success .pb-icon {
  background: var(--ok);
}

.pb-title-block {
  flex: 1;
  min-width: 0;
}

.pb-eyebrow {
  margin: 0;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.08em;
  color: var(--accent-deep);
  text-transform: uppercase;
}

.practice-bar--success .pb-eyebrow {
  color: var(--ok);
}

.pb-title-block h3 {
  margin: 1px 0 2px;
  font-size: 15px;
  font-weight: 800;
}

.pb-goal {
  margin: 0;
  font-size: 12.5px;
  color: var(--ink-soft);
}

.pb-actions {
  display: flex;
  gap: 8px;
  flex: none;
}

.pb-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border-radius: 8px;
  border: 1px solid var(--accent);
  background: var(--accent);
  color: #fff;
  font-size: 12.5px;
  font-weight: 700;
  padding: 7px 12px;
  cursor: pointer;
  white-space: nowrap;
}

.pb-btn:hover {
  background: var(--accent-deep);
  border-color: var(--accent-deep);
}

.pb-btn--ghost {
  background: transparent;
  border-color: var(--line-strong);
  color: var(--ink-soft);
}

.pb-btn--ghost:hover {
  border-color: var(--ink-faint);
  color: var(--ink);
  background: rgba(255, 255, 255, 0.6);
}

.pb-steps {
  margin-top: 12px;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.pb-step {
  display: flex;
  gap: 9px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: rgba(255, 253, 248, 0.8);
}

.pb-step--done {
  border-color: #aed8c0;
  background: var(--ok-soft);
}

.pb-step--active {
  border-color: var(--accent);
  background: #fff;
}

.pb-step__dot {
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--bg-grid);
  color: var(--ink-soft);
  font-size: 12px;
  font-weight: 800;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 1px;
}

.pb-step--done .pb-step__dot {
  background: var(--ok);
  color: #fff;
}

.pb-step--active .pb-step__dot {
  background: var(--accent);
  color: #fff;
}

.pb-step__body {
  min-width: 0;
}

.pb-step__title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
}

.pb-step--pending .pb-step__title {
  color: var(--ink-faint);
}

.pb-step__detail {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--ink-soft);
}

.pb-rule {
  margin-top: 10px;
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 9px 12px;
  border-radius: 9px;
  background: var(--danger-soft);
  border: 1px solid #f0b4b4;
  color: var(--danger-deep);
}

.pb-rule p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
}

.pb-success {
  margin-top: 10px;
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 9px 12px;
  border-radius: 9px;
  background: var(--ok-soft);
  border: 1px solid #aed8c0;
  color: var(--ok);
}

.pb-success p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
}

@media (max-width: 1100px) {
  .pb-steps {
    grid-template-columns: 1fr;
  }
}
</style>

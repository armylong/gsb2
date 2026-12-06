<script setup lang="ts">
import { computed, ref } from 'vue'
import type { DemoStore } from '../store'

const props = defineProps<{ store: DemoStore }>()
const s = props.store

const expanded = ref(false)

const layoutOptions = computed(() =>
  s.layout.calPoints.length === 0 ? [] : [
    { id: 'grid9', label: '3×3 九点' },
    { id: 'five', label: '5 点（四角 + 中心）' },
    { id: 'corners4', label: '4 点（只取四角）' },
  ],
)

const matrixText = computed(() => {
  const m = s.fit?.matrix
  if (!m) return '尚未求出矩阵。'
  const fmt = (v: number) => (Math.abs(v) < 0.0001 ? '0' : v.toFixed(4))
  return `[ ${fmt(m[0])}  ${fmt(m[1])}  ${fmt(m[2])} ]
[ ${fmt(m[3])}  ${fmt(m[4])}  ${fmt(m[5])} ]`
})

function fmt(v: number | null, digits = 1): string {
  if (v === null) return '—'
  return v.toFixed(digits)
}
</script>

<template>
  <section class="panel card" aria-label="采样设置">
    <header class="card-head">
      <h2 class="panel-title">采样与测试设置</h2>
      <span class="chip">{{ s.layout.name }}</span>
    </header>

    <div class="body">
      <label class="field">
        <span class="field-label">标定布局</span>
        <select :value="s.layoutId" @change="s.setLayout(($event.target as HTMLSelectElement).value)">
          <option v-for="opt in layoutOptions" :key="opt.id" :value="opt.id">{{ opt.label }}</option>
        </select>
      </label>

      <div class="counts">
        <span class="chip">样本 {{ s.samples.length }}</span>
        <span class="chip">启用 {{ s.usedCount }}</span>
        <span class="chip">禁用 {{ s.excludedCount }}</span>
        <span class="chip">测试点 {{ s.testRows.length }}</span>
        <span class="chip">自由点 {{ s.probeRows.length }}</span>
      </div>

      <div class="actions">
        <button class="btn btn-sm" @click="s.measureAllTests()">测量全部测试点</button>
        <button class="btn btn-sm btn-ghost" :disabled="s.probeRows.length === 0" @click="s.clearProbes()">
          清空自由点
        </button>
      </div>

      <details class="advanced" :open="expanded" @toggle="expanded = ($event.target as HTMLDetailsElement).open">
        <summary>查看当前矩阵与诊断数据</summary>
        <p class="matrix">{{ matrixText }}</p>
        <p class="diag-line">
          样本 {{ s.diagnostics?.usedCount ?? 0 }} ·
          条件数 {{ s.diagnostics && Number.isFinite(s.diagnostics.condition) ? s.diagnostics.condition.toFixed(1) : '∞' }} ·
          覆盖 {{ s.diagnostics ? (s.diagnostics.coverage * 100).toFixed(1) + '%' : '—' }}
        </p>
        <p class="diag-line">
          标定样本剩余 RMS {{ fmt(s.calSummary.rms) }} · 测试点 RMS {{ fmt(s.testSummary.rms) }}
        </p>
      </details>

      <p class="note">
        测试点（菱形）和自由点（小方块）从不参加拟合；它们只用于判断标定矩阵推到没采样的位置时还准不准。
      </p>
    </div>
  </section>
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px 0;
}

.body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 14px 14px;
}

.counts {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.advanced {
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 6px 9px;
  font-size: 12px;
}

.advanced summary {
  cursor: pointer;
  color: var(--text-secondary);
}

.matrix {
  margin: 6px 0 4px;
  font-family: var(--mono);
  font-size: 11.5px;
  white-space: pre;
  color: var(--text-primary);
}

.diag-line {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.note {
  margin: 0;
}
</style>

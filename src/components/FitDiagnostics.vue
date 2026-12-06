<script setup lang="ts">
import { computed } from 'vue'
import type { DemoStore } from '../store'
import { CONDITION_LIMIT } from '../core/fit'

const props = defineProps<{ store: DemoStore }>()
const s = props.store

const diag = computed(() => s.diagnostics)

const conditionText = computed(() => {
  const d = diag.value
  if (!d) return '—'
  if (!Number.isFinite(d.condition)) return '∞（退化）'
  return d.condition.toFixed(1)
})

const coverageText = computed(() => {
  const d = diag.value
  if (!d) return '—'
  return `${(d.coverage * 100).toFixed(1)}%`
})

const toneClass = computed(() => `tone-${s.conditionTone}`)

const trustText = computed(() => {
  if (!s.fit) return '没有可用于求矩阵的样本。'
  if (!s.reliable) return '当前结果不可靠，右侧不显示校正落点。'
  return '布局与点数足以支撑仿射矩阵。'
})
</script>

<template>
  <section class="panel card" aria-label="可靠性诊断">
    <header class="card-head">
      <h2 class="panel-title">什么时候结果不可靠</h2>
      <span class="pill" :class="toneClass">{{ s.reliable ? '可用' : '不可靠' }}</span>
    </header>

    <div class="body">
      <div class="metrics">
        <div class="metric">
          <span class="metric-label">参与拟合</span>
          <span class="metric-value">{{ s.usedCount }}</span>
          <span class="metric-note">至少 3 个</span>
        </div>
        <div class="metric">
          <span class="metric-label">条件数</span>
          <span class="metric-value">{{ conditionText }}</span>
          <span class="metric-note">&gt; {{ CONDITION_LIMIT }} 警示</span>
        </div>
        <div class="metric">
          <span class="metric-label">采样覆盖</span>
          <span class="metric-value">{{ coverageText }}</span>
          <span class="metric-note">&lt; 8% 过小</span>
        </div>
        <div class="metric">
          <span class="metric-label">已禁用</span>
          <span class="metric-value">{{ s.excludedCount }}</span>
          <span class="metric-note">其中可疑 {{ s.protectedCount }}</span>
        </div>
      </div>

      <p class="trust" aria-live="polite">{{ trustText }}</p>

      <ul v-if="s.problems.length > 0" class="problems" role="list">
        <li v-for="(p, i) in s.problems" :key="i" class="problem">
          <span class="problem-icon" :class="p.code === 'collinear' ? 'ic-critical' : p.code === 'too-few' ? 'ic-critical' : 'ic-warning'">
            {{ p.code === 'too-few' ? '!' : p.code === 'collinear' ? '×' : '△' }}
          </span>
          <span>{{ p.message }}</span>
        </li>
      </ul>

      <div class="drills" role="group" aria-label="不可靠布局演示">
        <button class="btn btn-sm" @click="s.keepOnly(s.degenerateCases.lineRowIds)">
          只用一行（共线）
        </button>
        <button class="btn btn-sm" @click="s.keepOnly(s.degenerateCases.lineDiagIds)">
          只用一条斜线
        </button>
        <button class="btn btn-sm" @click="s.keepOnly(s.degenerateCases.tripleIds)">
          只用三点
        </button>
        <button class="btn btn-sm" @click="s.enableAll()">恢复启用</button>
      </div>

      <p class="note">
        仿射标定要解 6 个未知量，平面布置下至少需要 3 个不共线的点；点都排在一条线上时，垂直于该方向的信息为零，
        矩阵会给出任意放大的尺度——这时页面会把结果标成不可靠，而不是假装还能用。
      </p>
    </div>
  </section>
</template>

<style scoped>
.ic-critical {
  color: var(--bad-text);
  background: var(--critical-wash);
}

.ic-warning {
  color: #6b4a00;
  background: var(--warn-wash);
}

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

.pill {
  padding: 1px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 650;
  border: 1px solid var(--border);
}

.tone-good {
  color: var(--ok-text);
  background: var(--good-wash);
}

.tone-warning {
  color: var(--text-primary);
  background: var(--warn-wash);
}

.tone-critical {
  color: var(--bad-text);
  background: var(--critical-wash);
}

.body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 14px 14px;
}

.metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(104px, 1fr));
  gap: 8px;
}

.metric {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 7px 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.metric-label {
  font-size: 11px;
  color: var(--text-muted);
}

.metric-value {
  font-size: 20px;
  font-weight: 650;
  line-height: 1.15;
  font-variant-numeric: tabular-nums;
}

.metric-note {
  font-size: 10.5px;
  color: var(--text-muted);
}

.trust {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.problems {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.problem {
  display: flex;
  gap: 7px;
  align-items: flex-start;
  font-size: 12.5px;
  line-height: 1.5;
}

.problem-icon {
  flex: none;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 11px;
}

.drills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.note {
  margin: 0;
}
</style>

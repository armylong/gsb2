<script setup lang="ts">
import { computed } from 'vue'
import type { DemoStore } from '../store'

const props = defineProps<{ store: DemoStore }>()
const s = props.store

const bits = computed(() => s.calibrationRows.filter((r) => r.bit))

function toggle(rowId: string) {
  const row = bits.value.find((r) => r.id === rowId)
  if (!row) return
  s.toggleExcluded(rowId)
}

function inject() {
  s.injectBadPair()
}

const afterEnabled = computed(() => s.calSummary)
</script>

<template>
  <section class="panel card" aria-label="错误读数的影响">
    <header class="card-head">
      <h2 class="panel-title">故意点歪的一对读数</h2>
      <span class="chip">可疑 {{ s.bitCount }} 个</span>
    </header>

    <div class="body">
      <p class="lead">
        给其中两点加上明显的人工偏移，它们就成了“坏样本”。一个坏读数会通过最小二乘把整张矩阵拽偏，
        而不是只影响自己——下面的开关可以一次只禁用一对中的一个，观察其他点和测试点怎么变。
      </p>

      <div class="pair-list">
        <div v-for="row in bits" :key="row.id" class="pair-row">
          <div class="pair-info">
            <span class="pair-id">{{ row.label }}</span>
            <span class="pair-meta">
              原始误差 <b>{{ row.beforeError?.toFixed(0) ?? '—' }}</b> · 剩余
              <b>{{ row.residual?.toFixed(1) ?? '—' }}</b>
            </span>
          </div>
          <button
            class="btn btn-sm"
            :class="{ 'btn-primary': !row.excluded }"
            :aria-pressed="!row.excluded"
            :title="row.excluded ? '重新让这个读数参与拟合' : '暂时让这个读数退出拟合'"
            @click="toggle(row.id)"
          >
            {{ row.excluded ? '已禁用（点此启用）' : '参与拟合（点此禁用）' }}
          </button>
        </div>
        <p v-if="bits.length === 0" class="muted empty">
          当前没有可疑读数。点下面的按钮，给前两个正常样本加一个明显的偏移。
        </p>
      </div>

      <div class="actions">
        <button class="btn" @click="inject">放入一对点歪的读数</button>
        <button
          class="btn btn-ghost"
          :disabled="s.excludedCount === 0"
          @click="s.enableAll()"
        >
          全部重新启用
        </button>
      </div>

      <div class="effect">
        <h3 class="section-label">禁用后的实时结果</h3>
        <div class="effect-grid">
          <div class="effect-item">
            <span class="effect-label">标定样本剩余 RMS</span>
            <b>{{ afterEnabled.count > 0 ? afterEnabled.rms.toFixed(1) : '—' }}</b>
          </div>
          <div class="effect-item">
            <span class="effect-label">测试点剩余 RMS</span>
            <b>{{ s.testSummary.count > 0 ? s.testSummary.rms.toFixed(1) : '—' }}</b>
          </div>
          <div class="effect-item">
            <span class="effect-label">仍参与拟合</span>
            <b>{{ s.usedCount }} / {{ s.calibrationRows.length }}</b>
          </div>
        </div>
        <p class="note">
          每禁用一次都重新求矩阵；这里的数字和右侧“标定后”区域会立刻一起变化。变化的方向要自己判断——
          错误读数被排除后，好点与测试点的误差应当一起下降。
        </p>
      </div>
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

.lead {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.pair-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pair-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.pair-info {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.pair-id {
  font-family: var(--mono);
  font-weight: 650;
  font-size: 12.5px;
}

.pair-meta {
  font-size: 11.5px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.pair-meta b {
  color: var(--text-primary);
}

.empty {
  font-size: 12.5px;
  margin: 0;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.effect {
  border-top: 1px solid var(--border);
  padding-top: 10px;
}

.effect-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
  gap: 8px;
  margin-bottom: 8px;
}

.effect-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.effect-label {
  font-size: 11px;
  color: var(--text-muted);
}

.effect-item b {
  font-size: 18px;
  font-variant-numeric: tabular-nums;
}

.note {
  margin: 0;
}
</style>

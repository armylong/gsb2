<script setup lang="ts">
import { computed } from 'vue'
import type { DemoStore, Row } from '../store'
import { residualBand } from '../core/records'

const props = defineProps<{ store: DemoStore }>()
const s = props.store

const filter = computed(() => s.calibrationRows)

function bandColor(v: number | null): string {
  if (v === null) return 'var(--text-muted)'
  return residualBand(v).color
}

function bandLabel(v: number | null): string {
  if (v === null) return '—'
  return residualBand(v).label
}

function fmt(v: number | null): string {
  if (v === null) return '—'
  return v < 10 ? v.toFixed(1) : Math.round(v).toString()
}

function select(row: Row) {
  s.selectedId = row.id
}

const selected = computed(() => s.selectedRow)
</script>

<template>
  <section class="panel card" aria-label="逐点标定记录">
    <header class="card-head">
      <div>
        <h2 class="panel-title">逐点标定</h2>
        <p class="panel-sub">每个原始读数都能对回它的目标点；可单独重做某一点，也可临时禁用。</p>
      </div>
      <span class="chip">使用 {{ s.usedCount }} / {{ s.calibrationRows.length }}</span>
    </header>

    <div class="table-wrap">
      <table class="data">
        <thead>
          <tr>
            <th scope="col">点</th>
            <th scope="col">目标 (x, y)</th>
            <th scope="col">原始读数 (x, y)</th>
            <th scope="col">标定前误差</th>
            <th scope="col">剩余误差</th>
            <th scope="col">状态</th>
            <th scope="col"><span class="sr-only">操作</span></th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in filter"
            :key="row.id"
            :aria-selected="s.selectedId === row.id"
            @click="select(row)"
          >
            <td class="mono">{{ row.label }}</td>
            <td class="mono">{{ row.target.x.toFixed(0) }}, {{ row.target.y.toFixed(0) }}</td>
            <td class="mono">
              <template v-if="row.raw">{{ row.raw.x.toFixed(1) }}, {{ row.raw.y.toFixed(1) }}</template>
              <span v-else class="muted">未采样</span>
            </td>
            <td class="mono">{{ fmt(row.beforeError) }}</td>
            <td class="mono">
              <span class="res-cell">
                <span class="res-dot" :style="{ background: bandColor(row.residual) }" />
                {{ fmt(row.residual) }}
              </span>
            </td>
            <td class="status-cell">
              <span v-if="row.excluded" class="tag tag-muted">已禁用</span>
              <span v-else-if="row.bit" class="tag tag-critical">可疑读数</span>
              <span v-else class="tag tag-good">参与拟合</span>
              <span v-if="row.redoCount > 0" class="redo" :title="`历史读数 ${row.historyLength} 条`">
                ↻{{ row.redoCount }}
              </span>
            </td>
            <td class="ops">
              <button class="btn btn-sm" :disabled="!row.captured" @click.stop="s.captureOne(row.id)">
                重做
              </button>
              <button
                class="btn btn-sm btn-ghost"
                :aria-pressed="row.excluded"
                @click.stop="s.toggleExcluded(row.id)"
              >
                {{ row.excluded ? '启用' : '禁用' }}
              </button>
              <button v-if="row.bit" class="btn btn-sm btn-ghost" @click.stop="s.clearInjected(row.id)">
                去歪
              </button>
            </td>
          </tr>
          <tr v-if="filter.length === 0">
            <td colspan="7" class="muted">还没有采样点，点“全部采一遍”或直接在右侧区域点目标。</td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer class="card-foot">
      <span class="muted">
        误差单位：逻辑像素（屏幕 1000×600 内的距离）。颜色带：≤2 良好，2–10 可察觉，
        &gt;10 需要处理。
      </span>
    </footer>

    <div v-if="selected" class="detail">
      <h3 class="section-label">选中的点 {{ selected.label }}</h3>
      <p class="detail-line">
        目标 <span class="mono">({{ selected.target.x.toFixed(0) }}, {{ selected.target.y.toFixed(0) }})</span>
        → 原始读数
        <span class="mono" v-if="selected.raw">({{ selected.raw.x.toFixed(1) }}, {{ selected.raw.y.toFixed(1) }})</span>
        <span v-else class="muted">未采样</span>。
        <template v-if="selected.corrected">
          标定后落在
          <span class="mono">({{ selected.corrected.x.toFixed(1) }}, {{ selected.corrected.y.toFixed(1) }})</span>
          ，偏差 {{ fmt(selected.residual) }}（{{ bandLabel(selected.residual) }}）。
        </template>
      </p>
      <p class="detail-line muted">
        历史读数 {{ selected.historyLength }} 条<template v-if="selected.redoCount">，已重做 {{ selected.redoCount }} 次</template>。
        重做不会覆盖旧读数，原始记录保留。
      </p>
    </div>
  </section>
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px 6px;
}

.table-wrap {
  max-height: 340px;
  overflow: auto;
}

.mono {
  font-family: var(--mono);
  font-size: 12px;
}

.res-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.res-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
}

.tag {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  background: var(--surface-1);
  border: 1px solid var(--border);
}

.tag-good {
  color: var(--ok-text);
}

.tag-critical {
  color: var(--bad-text);
}

.tag-muted {
  color: var(--text-muted);
}

.redo {
  margin-left: 5px;
  font-size: 11px;
  color: var(--text-muted);
}

.ops {
  display: flex;
  gap: 4px;
  white-space: nowrap;
}

.status-cell {
  white-space: nowrap;
}

.card-foot {
  padding: 6px 14px 8px;
  font-size: 11.5px;
  border-top: 1px solid var(--grid);
}

.detail {
  padding: 8px 14px 14px;
  border-top: 1px solid var(--border);
}

.detail-line {
  margin: 0 0 4px;
  font-size: 12.5px;
  line-height: 1.6;
}

@media (max-width: 720px) {
  .ops {
    flex-direction: column;
  }
}
</style>

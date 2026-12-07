<script setup lang="ts">
import { computed, ref } from 'vue'
import { state, actions, bundle, gapMap, stats } from './store'
import { buildLiveChart } from './lib/chart-model'
import { exportEventsCsv, exportPairsCsv, exportJson } from './lib/exporter'
import ClockFaces from './components/ClockFaces.vue'
import TimelineChart from './components/TimelineChart.vue'
import CalibrationPanel from './components/CalibrationPanel.vue'
import PairingPanel from './components/PairingPanel.vue'
import EventTables from './components/EventTables.vue'
import SnapshotSection from './components/SnapshotSection.vue'

const zoomFactor = ref(1)
const toastMsg = ref('')
let toastTimer: ReturnType<typeof setTimeout> | null = null

function toast(msg: string): void {
  toastMsg.value = msg
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toastMsg.value = ''), 2600)
}

const overlaySnapshots = computed(() =>
  state.snapshots.filter((s) => state.overlaySnapshotIds.includes(s.id)),
)

const chartModel = computed(() => buildLiveChart(state, bundle.value, gapMap.value, overlaySnapshots.value))

function onPin(): void {
  const snap = actions.pinSnapshot()
  toast(`已固定「${snap.label}」：校准再改也不会动这条旧时间线`)
}

function onRegenerate(): void {
  if (!window.confirm('重新生成示例将覆盖当前校准、配对与固定线（可用导出先备份），确定？')) return
  actions.generateSampleData()
  zoomFactor.value = 1
  toast('已生成新的双钟样例并给出容差建议配对')
}

function onExport(kind: 'events' | 'pairs' | 'json'): void {
  if (kind === 'events') {
    exportEventsCsv(state, bundle.value, gapMap.value)
    toast('已导出事件清单 CSV：含经核对配对与全部未成对信号位置')
  } else if (kind === 'pairs') {
    exportPairsCsv(state, bundle.value, gapMap.value)
    toast('已导出配对清单 CSV')
  } else {
    exportJson(state, bundle.value)
    toast('已导出全量 JSON（校准版本 / 事件 / 配对 / 固定线）')
  }
}

function toggleTheme(): void {
  actions.setTheme(state.theme === 'dark' ? 'light' : 'dark')
}
</script>

<template>
  <div class="app">
    <!-- 顶栏 -->
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="9" stroke="#fff" stroke-width="1.8" />
            <path d="M12 7v5l3.5 2" stroke="#fff" stroke-width="1.8" stroke-linecap="round" />
            <path d="M3 12H1.5M22.5 12H21M12 3V1.5M12 22.5V21" stroke="#fff" stroke-width="1.6" stroke-linecap="round" />
          </svg>
        </div>
        <div>
          <h1>双钟对时 · 信号时间线工作台</h1>
          <p>两块走速不同的练习钟 → 校准换算 → 容差配对 → 核对导出（Vue 3 + TypeScript 本地页面，数据不出浏览器）</p>
        </div>
      </div>
      <div class="top-actions">
        <button class="btn btn-sm" @click="toggleTheme" :title="state.theme === 'dark' ? '切换浅色' : '切换深色'">
          {{ state.theme === 'dark' ? '☀️ 浅色' : '🌙 深色' }}
        </button>
        <button class="btn btn-sm" @click="onRegenerate">🔄 重新生成示例</button>
        <button class="btn btn-primary" @click="onPin">📌 固定当前时间线</button>
        <span class="spacer" style="flex:0 0 auto;width:2px"></span>
        <button class="btn btn-sm" @click="onExport('events')">导出事件 CSV</button>
        <button class="btn btn-sm" @click="onExport('pairs')">导出配对 CSV</button>
        <button class="btn btn-sm" @click="onExport('json')">导出 JSON</button>
      </div>
    </header>

    <!-- 页面生成的参考钟与虚拟钟 -->
    <ClockFaces />

    <!-- 主时间线 -->
    <section class="card" aria-label="共同参考时间线">
      <div class="chart-toolbar">
        <div class="legend">
          <span class="legend-item"><span class="legend-swatch" style="background:var(--series-a)"></span>钟 A 信号</span>
          <span class="legend-item"><span class="legend-swatch" style="background:var(--series-b)"></span>钟 B 信号</span>
          <span class="legend-item">
            <span class="legend-swatch" style="background:var(--surface);border:2px solid var(--ink-2)"></span>外推读数
          </span>
          <span class="legend-item"><span class="legend-line"></span>已核对/人工配对</span>
          <span class="legend-item"><span class="legend-line dashed"></span>超容差</span>
          <span class="legend-item"><span class="legend-swatch" style="background:transparent;border:1.6px dashed var(--ghost)"></span>固定线虚影</span>
        </div>
        <div class="zoom-control">
          <span>缩放</span>
          <input v-model.number="zoomFactor" type="range" min="0.5" max="10" step="0.1" aria-label="时间线缩放" />
          <span class="tnum small" style="min-width:42px">{{ zoomFactor.toFixed(1) }}×</span>
          <button class="btn btn-sm" @click="zoomFactor = 1">适应宽度</button>
        </div>
      </div>

      <div v-if="state.snapshots.length" class="overlay-row">
        <span class="small muted">叠加固定线：</span>
        <label v-for="s in state.snapshots" :key="s.id" class="checkbox-row" :title="s.label">
          <input
            type="checkbox"
            :checked="state.overlaySnapshotIds.includes(s.id)"
            @change="actions.toggleOverlay(s.id)"
          />
          <span class="snap-legend-label">v{{ s.versionSeq }} {{ s.label }}</span>
        </label>
      </div>

      <TimelineChart
        :domain="state.domain"
        :marks="chartModel.marks"
        :links="chartModel.links"
        :calibs="chartModel.calibs"
        :ghosts="chartModel.ghosts"
        :selected-id="state.selectedEventId"
        :zoom-factor="zoomFactor"
        @select-event="actions.selectEvent($event)"
        @select-pair="actions.selectPair($event)"
      />

      <div class="stat-strip">
        <span class="stat-chip">钟 A 上报 <b>{{ stats.countA }}</b></span>
        <span class="stat-chip">钟 B 上报 <b>{{ stats.countB }}</b></span>
        <span class="stat-chip">配对 <b>{{ stats.pairs }}</b>（已核对 <b>{{ stats.reviewed }}</b>）</span>
        <span class="stat-chip" :class="{ 'chip-flag': stats.flagged > 0 }">
          超容差 <b>{{ stats.flagged }}</b>
        </span>
        <span class="stat-chip">校准范围外估算 <b>{{ stats.extrap }}</b></span>
        <span class="stat-chip">未成对信号 <b>{{ stats.unpaired }}</b></span>
      </div>

      <details class="adv" style="margin-top:12px">
        <summary>本次样例生成了哪些校准点之外的读数与异常（共 {{ state.sampleNotes.length }} 条说明）</summary>
        <ul class="notes-list">
          <li v-for="(n, i) in state.sampleNotes" :key="i">{{ n }}</li>
        </ul>
      </details>
    </section>

    <!-- 校准 + 配对 -->
    <div class="grid-2">
      <CalibrationPanel />
      <PairingPanel />
    </div>

    <!-- 原始信号表 -->
    <EventTables />

    <!-- 固定时间线 -->
    <SnapshotSection />

    <footer class="page-footer">
      <p>
        方法说明：每块钟以自己的若干「（参考时刻, 盘面读数）」对时点建立分段线性换算——校准点之间为<b>内插</b>，
        超出校准读数范围的事件用最近一段斜率<b>外推</b>并单独标注；配对在换算后的参考时间上按容差做一对一贪心辅助，
        人工配对始终保留；校准每次提交都生成版本，固定线存档当时位置；导出 CSV 同时包含已核对配对的合并时间
        （两侧换算均值）与全部未确认信号的换算位置。所有数据仅保存在本机浏览器 localStorage，可导出 JSON 归档。
      </p>
    </footer>
  </div>

  <div v-if="toastMsg" class="toast-note" role="status">{{ toastMsg }}</div>
</template>

<style scoped>
.overlay-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  margin: 0 0 8px;
  padding: 7px 10px;
  background: color-mix(in srgb, var(--ghost) 7%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--ghost) 25%, transparent);
  border-radius: 10px;
}
.snap-legend-label {
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chip-flag {
  color: var(--critical);
  border-color: color-mix(in srgb, var(--critical) 40%, var(--grid));
}
.notes-list {
  margin: 10px 0 2px;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
  color: var(--ink-2);
}
.page-footer {
  margin-top: 8px;
  padding: 16px 4px 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.7;
}
.page-footer p {
  margin: 0;
  max-width: 1100px;
}
</style>

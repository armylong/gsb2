<script setup lang="ts">
import { computed } from 'vue'
import { PAIRINGS, PAIRING_MAP, PIECE_MAP, EDGE_MAP } from '../pattern/catalog'
import { evaluatePair, type PairReport } from '../pattern/check'
import { store, requestLocate, demoGatherOverLimit, updateThreshold, resetThresholds, selectPair } from '../store'
import SeamCompareChart from './SeamCompareChart.vue'

const size = computed(() => store.dataset[store.activeSize])

const reports = computed<Record<string, PairReport>>(() => {
  const out: Record<string, PairReport> = {}
  for (const p of PAIRINGS) {
    out[p.id] = evaluatePair(p.id, size.value.points, size.value.notchF, store.thresholds)
  }
  return out
})

const report = computed<PairReport>(() => reports.value[store.selectedPairId] ?? reports.value.shoulder)
const pairing = computed(() => report.value.pairing)

const statusMeta = (r: PairReport): { cls: string; label: string; dot: string } => {
  if (r.overall === 'error') return { cls: 'tag-error', label: r.firstMismatchKey ? '缺口错位' : '长度超差', dot: '#dc2626' }
  if (r.overall === 'reserve') return { cls: 'tag-reserve', label: '预留收褶', dot: '#d97706' }
  if (r.overall === 'warn') return { cls: 'tag-warn', label: '注意', dot: '#ea580c' }
  return { cls: 'tag-ok', label: '可直接缝', dot: '#15803d' }
}

const bannerClass = computed(() => {
  const o = report.value.overall
  if (o === 'error') return 'verdict-error'
  if (o === 'reserve') return 'verdict-reserve'
  if (o === 'warn') return 'verdict-warn'
  return 'verdict-ok'
})
const bannerIcon = computed(() => (report.value.overall === 'ok' || report.value.overall === 'reserve' ? '✓' : '!'))

const maxLen = computed(() => Math.max(report.value.lenA, report.value.lenB, 1))
const barWidth = (len: number) => `${(len / maxLen.value) * 100}%`

// 预留区间刻度尺域
const reserveDomain = computed(() => Math.max(store.thresholds.gatherMax * 1.15, (report.value.reserveExtra ?? 0) * 1.1, 1))
const reservePct = (v: number) => `${Math.min(100, (v / reserveDomain.value) * 100)}%`
const reserveMarkerBad = computed(
  () =>
    report.value.lengthVerdict === 'reserve-high' ||
    report.value.lengthVerdict === 'reserve-low',
)

function locate(key: string): void {
  requestLocate(store.selectedPairId, key, 'locate')
}

function onThreshold(key: 'lengthTol' | 'notchTol' | 'gatherMin' | 'gatherMax', e: Event): void {
  const v = parseFloat((e.target as HTMLInputElement).value)
  if (!Number.isNaN(v)) updateThreshold(key, v)
}

const edgePieceLabel = (edgeId: string) => PIECE_MAP[EDGE_MAP[edgeId].piece].label
</script>

<template>
  <div>
    <div class="panel-section">
      <div class="section-title">配对缝边（当前号型：{{ size.label }} {{ size.code }}）</div>
      <div class="pair-list">
        <button
          v-for="p in PAIRINGS"
          :key="p.id"
          class="pair-item"
          :class="{ active: store.selectedPairId === p.id }"
          @click="selectPair(p.id)"
        >
          <span class="pair-dot" :style="{ background: statusMeta(reports[p.id]).dot }" />
          <span>
            <span class="pair-title">{{ p.title }}</span>
            <span class="pair-sub" style="display: block">
              {{ edgePieceLabel(p.a) }} ↔ {{ edgePieceLabel(p.b) }}<span v-if="p.reverse"> · 反向</span>
            </span>
          </span>
          <span class="pair-right">
            <span class="pair-len">{{ reports[p.id].lenA.toFixed(1) }} / {{ reports[p.id].lenB.toFixed(1) }}</span>
            <span class="pair-tag" :class="statusMeta(reports[p.id]).cls">{{ statusMeta(reports[p.id]).label }}</span>
          </span>
        </button>
      </div>
    </div>

    <SeamCompareChart :report="report" @locate="locate" />

    <div class="verdict-banner" :class="bannerClass">
      <span class="v-icon">{{ bannerIcon }}</span>
      <div>
        <div>{{ report.lengthMessage }}</div>
        <div v-if="report.firstMismatchKey" style="margin-top: 4px">
          {{ report.messages.find((m) => m.level === 'error' && m.text.includes('第一处'))?.text ?? '' }}
          <button class="locate-link" style="margin-left: 8px" @click="locate(report.firstMismatchKey!)">
            在两块纸样上定位 →
          </button>
        </div>
      </div>
    </div>

    <div class="orientation-note" :class="{ reverse: pairing.reverse }">
      <strong>{{ pairing.reverse ? '反向对照：' : '同向对照：' }}</strong>{{ pairing.hint }}
    </div>

    <div class="meta-grid">
      <div class="meta-box">
        <div class="meta-label">A 边 · {{ EDGE_MAP[pairing.a].label }}</div>
        <div class="meta-value" style="color: #2563eb">{{ report.lenA.toFixed(2) }}<span style="font-size: 12px"> cm</span></div>
        <div class="meta-sub">{{ edgePieceLabel(pairing.a) }} ｜ {{ EDGE_MAP[pairing.a].anchors.length }} 个锚点</div>
      </div>
      <div class="meta-box">
        <div class="meta-label">B 边 · {{ EDGE_MAP[pairing.b].label }}</div>
        <div class="meta-value" style="color: #0d9488">{{ report.lenB.toFixed(2) }}<span style="font-size: 12px"> cm</span></div>
        <div class="meta-sub">{{ edgePieceLabel(pairing.b) }} ｜ {{ pairing.reverse ? '方向已翻转对照' : '同向' }}</div>
      </div>
    </div>

    <div class="length-bars">
      <div class="length-row">
        <span>A</span>
        <div class="length-track"><div class="length-fill" :style="{ width: barWidth(report.lenA), background: '#2563eb' }" /></div>
        <span class="length-num">{{ report.lenA.toFixed(2) }}</span>
      </div>
      <div class="length-row">
        <span>B</span>
        <div class="length-track"><div class="length-fill" :style="{ width: barWidth(report.lenB), background: '#0d9488' }" /></div>
        <span class="length-num">{{ report.lenB.toFixed(2) }}</span>
      </div>
      <div style="font-size: 11.5px; color: var(--ink-soft); margin-top: 2px">
        长度差 A−B =
        <strong :style="{ color: Math.abs(report.diffAB) <= store.thresholds.lengthTol ? 'var(--ok)' : 'var(--err)' }">
          {{ report.diffAB >= 0 ? '+' : '' }}{{ report.diffAB.toFixed(2) }} cm
        </strong>
        （公差 ±{{ store.thresholds.lengthTol.toFixed(1) }}）
      </div>
    </div>

    <!-- 收褶预留区间 -->
    <div v-if="report.reserveExtra != null" class="panel-section reserve-meter">
      <div class="section-title" style="margin-bottom: 6px">
        收褶/吃势预留量
        <span class="pair-tag" :class="statusMeta(report).cls">{{ statusMeta(report).label }}</span>
      </div>
      <div class="reserve-track">
        <div
          class="reserve-band"
          :style="{ left: reservePct(store.thresholds.gatherMin), width: `calc(${reservePct(store.thresholds.gatherMax)} - ${reservePct(store.thresholds.gatherMin)})` }"
        />
        <div class="reserve-marker" :class="{ bad: reserveMarkerBad }" :style="{ left: reservePct(report.reserveExtra) }" />
      </div>
      <div class="reserve-scale">
        <span>0</span>
        <span>下限 {{ store.thresholds.gatherMin.toFixed(1) }}</span>
        <span>上限 {{ store.thresholds.gatherMax.toFixed(1) }}</span>
        <span>{{ reserveDomain.toFixed(1) }}cm</span>
      </div>
      <p style="font-size: 11.5px; line-height: 1.6; color: var(--ink-soft); margin: 6px 0 0">
        {{ pairing.reserve?.note }}。区间内的多出长度是刻意预留的收褶量；超出上限才判问题。
      </p>
      <div class="btn-row">
        <button class="btn btn-danger-ghost btn-sm" @click="demoGatherOverLimit(pairing, report.reserveExtra!)">
          把上限调低到当前值之下，看超限报警
        </button>
      </div>
    </div>

    <!-- 缺口站位表 -->
    <div class="panel-section">
      <div class="section-title">对齐缺口 · 端距与差值（已按配对方向映射）</div>
      <table class="station-table">
        <thead>
          <tr>
            <th>缺口</th>
            <th style="text-align: right">A 端距</th>
            <th style="text-align: right">B 端距</th>
            <th style="text-align: right">Δ</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="s in report.stations"
            :key="s.key"
            class="station-row"
            :class="{ 'first-mismatch': report.firstMismatchKey === s.key }"
            @click="s.status === 'mismatch' && locate(s.key)"
          >
            <td class="station-name">{{ s.label }}</td>
            <td style="text-align: right">{{ s.dA?.toFixed(2) ?? '—' }}</td>
            <td style="text-align: right">{{ s.dB?.toFixed(2) ?? '—' }}</td>
            <td style="text-align: right; font-weight: 700" :style="{ color: s.status === 'mismatch' ? 'var(--err)' : 'var(--ink)' }">
              {{ s.delta != null ? (s.delta >= 0 ? '+' : '') + s.delta.toFixed(2) : '—' }}
            </td>
            <td>
              <span class="station-status" :class="s.status === 'ok' ? 'ok' : 'bad'">
                {{ s.status === 'ok' ? '对齐' : s.status === 'mismatch' ? '错位' : '缺失' }}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="report.firstMismatchKey" class="btn-row">
        <button class="btn btn-primary btn-sm" @click="locate(report.firstMismatchKey!)">
          📍 定位第一处错位（两块纸样同时高亮）
        </button>
      </div>
    </div>

    <details class="threshold-details">
      <summary>判定公差设置（只影响判定，不改变纸样长度）</summary>
      <div class="threshold-grid">
        <div class="field">
          <label>长度公差 cm</label>
          <input type="number" step="0.1" min="0" :value="store.thresholds.lengthTol" @change="onThreshold('lengthTol', $event)" />
        </div>
        <div class="field">
          <label>缺口公差 cm</label>
          <input type="number" step="0.1" min="0" :value="store.thresholds.notchTol" @change="onThreshold('notchTol', $event)" />
        </div>
        <div class="field">
          <label>收褶下限 cm</label>
          <input type="number" step="0.1" min="0" :value="store.thresholds.gatherMin" @change="onThreshold('gatherMin', $event)" />
        </div>
        <div class="field">
          <label>收褶上限 cm</label>
          <input type="number" step="0.1" min="0" :value="store.thresholds.gatherMax" @change="onThreshold('gatherMax', $event)" />
        </div>
      </div>
      <div class="btn-row">
        <button class="btn btn-ghost btn-sm" @click="resetThresholds">恢复默认公差</button>
      </div>
    </details>
  </div>
</template>

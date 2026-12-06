<script setup lang="ts">
import { computed } from 'vue'
import { state, sampleSet, analysis, probeIndex, probeSampleRead } from '../core/store'
import { formatNum, formatTime } from '../core/signal'

const ss = computed(() => sampleSet.value)
const an = computed(() => analysis.value)
const psr = computed(() => probeSampleRead.value)
const near = computed(() => probeIndex.value)

const probeRows = computed(() => [
  {
    name: 'CH1',
    color: '#3fc6d8',
    sample: psr.value.y1Sample,
    ideal: psr.value.y1Ideal,
    nearestValue: ss.value.y1[near.value],
    dc: state.params.ch1.offset,
    amp: state.params.ch1.amplitude,
  },
  {
    name: 'CH2',
    color: '#e8b04b',
    sample: psr.value.y2Sample,
    ideal: psr.value.y2Ideal,
    nearestValue: ss.value.y2[near.value],
    dc: state.params.ch2.offset,
    amp: state.params.ch2.amplitude,
  },
])

const diagItems = computed(() => {
  const cov = an.value.coverage
  const items: Array<{ level: 'ok' | 'warn' | 'bad' | 'info'; text: string }> = []
  if (cov.figureComplete) {
    items.push({
      level: 'ok',
      text: `轨迹已覆盖完整图形周期（${cov.figurePeriod?.toFixed(3)} s，窗口 ${cov.duration.toFixed(2)} s ≈ ${cov.figureCycles.toFixed(2)} 圈），闭合/判峰条件充分。`,
    })
  } else {
    items.push({ level: 'bad', text: cov.notes[0] ?? '轨迹未走完一个完整周期。' })
  }
  for (const note of cov.notes) {
    if (!cov.figureComplete && note === cov.notes[0]) continue
    const level = note.includes('漏掉') ? 'bad' : note.includes('不足') || note.includes('漂移') || note.includes('不是整数') || note.includes('低估') ? 'warn' : 'info'
    items.push({ level, text: note })
  }
  return items
})

const levelIcon: Record<string, string> = { ok: '✓', warn: '!', bad: '✕', info: 'i' }
</script>

<template>
  <section class="card inspect-card">
    <header class="card-head">
      <h2>探针读数与采样诊断</h2>
      <span class="mono head-meta">t = {{ state.probeT.toFixed(3) }} s · 最近样点 #{{ near }}</span>
    </header>
    <div class="card-body inspect-body">
      <!-- 探针：样点读出 vs 理想值 -->
      <h3 class="sub-title">探针处：样点折线读出 vs 理想值</h3>
      <div class="table-scroll">
        <table class="data-table compact">
          <thead>
            <tr>
              <th>通道</th>
              <th>样点折线读数</th>
              <th>理想值 t* 处</th>
              <th>读数偏差</th>
              <th>最近样点值 #{{ near }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in probeRows" :key="r.name">
              <td>
                <span class="ch-dot" :style="{ background: r.color }"></span>{{ r.name }}
              </td>
              <td class="mono strong">{{ formatNum(r.sample, 3) }} V</td>
              <td class="mono">{{ formatNum(r.ideal, 3) }} V</td>
              <td class="mono" :class="Math.abs(r.sample - r.ideal) > 0.05 ? 'warn' : 'ok'">
                {{ (r.sample - r.ideal >= 0 ? '+' : '') + (r.sample - r.ideal).toFixed(3) }}
              </td>
              <td class="mono dim">{{ formatNum(r.nearestValue, 3) }} V</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="note-text">
        探针停在样点之间时，「样点折线读数」是采样折线（屏幕上的折线）在该位置的线性插值；
        「理想值」是生成信号在同一时刻的连续值。暂停后用 ◀| / |▶ 或 ← → 可逐点移动，
        步进正好是一个 Δt。
      </p>

      <!-- 峰读数对照 -->
      <h3 class="sub-title">峰读数对照（窗口内）</h3>
      <div class="table-scroll">
        <table class="data-table compact">
          <thead>
            <tr>
              <th>通道</th>
              <th>理想峰值 DC+A</th>
              <th>样点序列最大值</th>
              <th>峰幅损失</th>
              <th>理想峰/配对样点峰</th>
              <th>漏峰/低估</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="au in an.audits" :key="au.channel">
              <td>
                <span class="ch-dot" :style="{ background: au.channel === 1 ? '#3fc6d8' : '#e8b04b' }"></span>CH{{ au.channel }}
              </td>
              <td class="mono">{{ formatNum(au.idealMax, 3) }} V</td>
              <td class="mono strong">{{ formatNum(au.sampleMax, 3) }} V</td>
              <td class="mono" :class="au.idealMax - au.sampleMax > 0.05 ? 'warn' : 'ok'">
                {{ (au.idealMax - au.sampleMax).toFixed(3) }} V
              </td>
              <td class="mono">{{ au.idealPeaks.length }} / {{ au.rows.filter((r) => r.sampledPeak).length }}</td>
              <td class="mono">
                <span v-if="au.missedCount" class="bad">漏 {{ au.missedCount }}</span>
                <span v-if="au.weakCount" class="warn">低估 {{ au.weakCount }}</span>
                <span v-if="!au.missedCount && !au.weakCount" class="ok">正常</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 覆盖与采样诊断 -->
      <h3 class="sub-title">轨迹走完了吗 · 采样质量</h3>
      <ul class="diag-list">
        <li v-for="(d, i) in diagItems" :key="i" class="diag-item" :class="`level-${d.level}`">
          <span class="diag-icon">{{ levelIcon[d.level] }}</span>
          <span>{{ d.text }}</span>
        </li>
      </ul>
      <div class="coverage-grid">
        <div class="cov-cell">
          <span>CH1 覆盖周期</span><b class="mono">{{ an.coverage.cycles1.toFixed(2) }}</b>
        </div>
        <div class="cov-cell">
          <span>CH2 覆盖周期</span><b class="mono">{{ an.coverage.cycles2.toFixed(2) }}</b>
        </div>
        <div class="cov-cell">
          <span>图形闭合周期</span><b class="mono">{{ an.coverage.figurePeriod != null ? an.coverage.figurePeriod.toFixed(3) + ' s' : '—' }}</b>
        </div>
        <div class="cov-cell">
          <span>采样间距</span><b class="mono">{{ (ss.dt * 1000).toFixed(1) }} ms</b>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.inspect-card {
  grid-column: span 1;
}
.head-meta {
  font-size: 11px;
  color: var(--ink-3);
  font-weight: 400;
}
.inspect-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sub-title {
  font-size: 13px;
  font-weight: 650;
  color: var(--ink-1);
  margin: 6px 0 0;
}
.table-scroll {
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: 10px;
}
.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11.5px;
  min-width: 420px;
}
.data-table th {
  text-align: left;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--ink-3);
  padding: 7px 9px;
  background: rgba(255, 255, 255, 0.03);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.data-table td {
  padding: 6px 9px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.1);
  color: var(--ink-2);
  white-space: nowrap;
}
.data-table tr:last-child td {
  border-bottom: none;
}
.mono {
  font-family: var(--mono);
}
.strong {
  font-weight: 700;
  color: var(--ink-1);
}
.dim {
  color: var(--ink-3);
}
.ok {
  color: var(--good);
}
.warn {
  color: var(--warn);
}
.bad {
  color: var(--bad);
}
.ch-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 6px;
}
.note-text {
  margin: 0;
  font-size: 11px;
  line-height: 1.7;
  color: var(--ink-3);
}
.diag-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.diag-item {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  font-size: 12px;
  line-height: 1.65;
  color: var(--ink-2);
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--field);
}
.diag-icon {
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 11px;
  font-weight: 800;
  font-family: var(--mono);
  margin-top: 1px;
}
.level-ok .diag-icon {
  background: color-mix(in srgb, var(--good) 18%, transparent);
  color: var(--good);
}
.level-warn .diag-icon {
  background: color-mix(in srgb, var(--warn) 18%, transparent);
  color: var(--warn);
}
.level-bad .diag-icon {
  background: color-mix(in srgb, var(--bad) 18%, transparent);
  color: var(--bad);
}
.level-info .diag-icon {
  background: color-mix(in srgb, var(--info) 18%, transparent);
  color: var(--info);
}
.level-bad {
  border-color: color-mix(in srgb, var(--bad) 35%, var(--border));
}
.level-warn {
  border-color: color-mix(in srgb, var(--warn) 30%, var(--border));
}
.coverage-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
}
.cov-cell {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 6px 10px;
  background: var(--field);
  font-size: 11px;
  color: var(--ink-3);
}
.cov-cell b {
  font-size: 12.5px;
  color: var(--ink-1);
  font-weight: 600;
}
</style>

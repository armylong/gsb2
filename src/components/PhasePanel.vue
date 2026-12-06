<script setup lang="ts">
import { computed } from 'vue'
import { analysis, state, probeSampleRead } from '../core/store'
import { normDeg, formatTime, formatNum } from '../core/signal'

const ph = computed(() => analysis.value.phase)
const cov = computed(() => analysis.value.coverage)
const geo = computed(() => ph.value.geometry)

const deltaClass = computed(() => {
  const d = Math.abs(ph.value.idealDeltaDeg)
  if (d < 1) return 'delta-zero'
  if (d > 179) return 'delta-pi'
  return ''
})

/** 异频时探针时刻的瞬时相对相位 */
const instantRel = computed(() => {
  if (ph.value.sameFrequency) return null
  return normDeg(ph.value.rawDeltaDeg + 360 * cov.value.frequencyDelta * state.probeT)
})

function ms(v: number): string {
  return `${v >= 0 ? '+' : ''}${(v * 1000).toFixed(1)}`
}

function pairSampleText(p: (typeof ph.value.pairs)[number]): string {
  return p.measuredDeltaDeg == null ? '—' : `${p.measuredDeltaDeg >= 0 ? '+' : ''}${p.measuredDeltaDeg.toFixed(1)}°`
}
</script>

<template>
  <section class="card phase-card">
    <header class="card-head">
      <h2>相位差读数 · 可复查</h2>
      <span v-if="ph.applicable" class="badge badge-ok">同频 · 有效</span>
      <span v-else class="badge badge-off">读数不适用</span>
    </header>

    <div class="card-body phase-body">
      <!-- 不适用：说明原因 -->
      <template v-if="!ph.applicable">
        <div class="block-banner">
          <div class="block-title">⚠ 这个相位差读数现在不能用</div>
          <ul>
            <li v-for="(r, i) in ph.blockedReasons" :key="i">{{ r }}</li>
          </ul>
        </div>
        <div v-if="!ph.sameFrequency" class="drift-box">
          <p>
            两路相位差随时间变化：Δφ(t) = φ₂−φ₁ + 360°·(f₂−f₁)·t。
            当前探针 t = {{ state.probeT.toFixed(3) }} s 处的瞬时相对相位为
            <b>{{ instantRel?.toFixed(1) }}°</b>，漂移速度
            <b>{{ cov.frequencyDelta >= 0 ? '+' : '' }}{{ cov.frequencyDelta.toFixed(2) }} Hz</b>
            （即每秒变化 {{ Math.abs(360 * cov.frequencyDelta).toFixed(0) }}°）。
          </p>
          <p class="muted">把两路频率调成相同（或载入「不同频率」样例对照观察图形不闭合）后，读数面板会自动恢复。</p>
        </div>
        <div v-else class="drift-box">
          <p>把振幅不为零的一路恢复后，峰时刻法与椭圆截距法会自动给出读数。</p>
        </div>
      </template>

      <!-- 适用：主读数 + 判峰 -->
      <template v-else>
        <div class="hero">
          <div class="hero-main" :class="deltaClass">
            <span class="hero-label">Δφ = φ₂ − φ₁（设定值，归一化到 ±180°）</span>
            <span class="hero-value">{{ ph.idealDeltaDeg >= 0 ? '+' : '' }}{{ ph.idealDeltaDeg.toFixed(1) }}<i>°</i></span>
            <span class="hero-sub">
              f₁ = f₂ = {{ ph.f1.toFixed(2) }} Hz · 周期 T = {{ ph.period?.toFixed(3) }} s ·
              窗口覆盖 {{ cov.figureCycles.toFixed(2) }} 个周期
            </span>
          </div>
          <div class="hero-lead" :class="`lead-${ph.leaderChannel}`">
            <span class="lead-arrow">
              {{ ph.leaderChannel === 2 ? 'CH2 先到峰 ⇒ CH2 超前' : ph.leaderChannel === 1 ? 'CH1 先到峰 ⇒ CH1 超前' : '同相 / 反相' }}
            </span>
            <p>{{ ph.leaderText }}</p>
          </div>
        </div>

        <div v-if="!ph.coverageEnough" class="warn-line">
          显示时间还没覆盖一整个周期（{{ cov.duration.toFixed(2) }} s &lt; {{ cov.figurePeriod?.toFixed(2) }} s），
          下面的峰对可能不全；把「显示时间」调大到至少 1 个周期再复查。
        </div>

        <!-- 峰时刻复查表 -->
        <h3 class="sub-title">① 峰时刻法复查（覆盖整周期时逐对判峰）</h3>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>峰对</th>
                <th>CH1 理想峰 t₁</th>
                <th>CH2 理想峰 t₂</th>
                <th>Δt = t₂−t₁</th>
                <th>Δφ = −360°·Δt/T</th>
                <th>样点峰测得</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in ph.pairs" :key="p.index">
                <td class="mono">#{{ p.index }}</td>
                <td class="mono c1">{{ formatTime(p.row1.idealT) }}<span class="idx">样点#{{ p.row1.nearestIndex }}</span></td>
                <td class="mono c2">{{ formatTime(p.row2.idealT) }}<span class="idx">样点#{{ p.row2.nearestIndex }}</span></td>
                <td class="mono" :class="p.deltaTIdeal < 0 ? 'c2' : 'c1'">{{ ms(p.deltaTIdeal) }} ms</td>
                <td class="mono strong">{{ p.deltaPhiFromTime >= 0 ? '+' : '' }}{{ p.deltaPhiFromTime.toFixed(1) }}°</td>
                <td class="mono">
                  <span :class="p.measuredDeltaDeg == null ? 'dim' : ph.sampleConfidence === 'high' ? 'ok' : 'warn'">
                    {{ pairSampleText(p) }}
                  </span>
                </td>
              </tr>
              <tr v-if="ph.pairs.length === 0">
                <td colspan="6" class="empty-row">窗口内没有配出对应峰，请加大显示时间或检查频率。</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="formula-note">
          判定规则：峰时刻 <code>tₖ = (k + 1/4 − φ/360)/f</code>；同周期一对峰满足
          <code>Δt = t₂ − t₁ = −T·(φ₂−φ₁)/360</code>。
          谁的峰时刻更小，谁先到峰、谁的相位超前。时间波形图顶部的括号标出了第 1 对峰的 Δt。
        </p>

        <!-- 椭圆截距法 -->
        <h3 class="sub-title">② 课本椭圆截距法交叉验证</h3>
        <div v-if="geo" class="geo-grid">
          <div class="geo-item">
            <span class="geo-k">竖直中心截距 y₀</span>
            <span class="geo-v">|y₀ − DC₂| / A₂ = {{ geo.ratioY != null ? geo.ratioY.toFixed(3) : '—' }}</span>
            <span class="geo-f">|Δφ| = arcsin(...) = <b>{{ geo.phiAbsY?.toFixed(1) ?? '—' }}°</b></span>
          </div>
          <div class="geo-item">
            <span class="geo-k">水平中心截距 x₀</span>
            <span class="geo-v">|x₀ − DC₁| / A₁ = {{ geo.ratioX != null ? geo.ratioX.toFixed(3) : '—' }}</span>
            <span class="geo-f">|Δφ| = arcsin(...) = <b>{{ geo.phiAbsX?.toFixed(1) ?? '—' }}°</b></span>
          </div>
          <div class="geo-item geo-main">
            <span class="geo-k">截距法综合 |Δφ|</span>
            <span class="geo-v big">{{ geo.phiAbs?.toFixed(1) }}°</span>
            <span class="geo-f">arcsin 只能给 0–90° 的绝对值，正负号/象限由上面的「谁先到峰」和 XY 走向箭头确定</span>
          </div>
        </div>
        <p class="formula-note">
          把坐标原点移到椭圆中心 (DC₁, DC₂)：x=A₁sinθ、y=A₂sin(θ+Δφ)，在 x=0 的中心线上截得
          y = DC₂ ± A₂sinΔφ，所以 <code>|sinΔφ| = |y截距−DC₂|/A₂</code>。
          XY 图上绿色菱形就是这些截距点，紫色虚线是保存的参照。
        </p>

        <!-- 样点测量可信度 -->
        <div class="sample-read-summary">
          <div class="srs-head">
            <h3 class="sub-title" style="margin:0">③ 样点峰法读数（受采样间距影响）</h3>
            <span class="badge" :class="ph.sampleConfidence === 'high' ? 'badge-ok' : ph.sampleConfidence === 'low' ? 'badge-warn' : 'badge-off'">
              {{ ph.sampleConfidence === 'high' ? '可信' : ph.sampleConfidence === 'low' ? '偏低可信度' : '无样点峰' }}
            </span>
          </div>
          <p v-if="ph.measuredDeltaDeg != null">
            对窗口内全部峰对的样点峰时刻取中位：
            <b class="mono">{{ ph.measuredDeltaDeg >= 0 ? '+' : '' }}{{ ph.measuredDeltaDeg.toFixed(1) }}°</b>
            <span v-if="ph.measuredSpreadDeg != null" class="muted">（峰对间离散中位 {{ ph.measuredSpreadDeg.toFixed(1) }}°）</span>
            ，与设定值偏差
            <b class="mono" :class="Math.abs(normDeg(ph.measuredDeltaDeg - ph.idealDeltaDeg)) < 5 ? 'ok' : 'warn'">
              {{ normDeg(ph.measuredDeltaDeg - ph.idealDeltaDeg) >= 0 ? '+' : '' }}{{ normDeg(ph.measuredDeltaDeg - ph.idealDeltaDeg).toFixed(1) }}°
            </b>。
          </p>
          <p v-else class="muted">粗采样下样点序列没有检出可配对的峰，请看下方探针/采样诊断中的漏峰标记。</p>
          <ul v-if="ph.notes.length" class="note-list">
            <li v-for="(n, i) in ph.notes" :key="i">{{ n }}</li>
          </ul>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.phase-card {
  grid-column: span 2;
}
.phase-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.badge {
  font-size: 11px;
  padding: 3px 10px;
  border-radius: 999px;
  font-family: var(--mono);
  border: 1px solid var(--border);
  white-space: nowrap;
}
.badge-ok {
  color: var(--good);
  border-color: color-mix(in srgb, var(--good) 45%, transparent);
  background: color-mix(in srgb, var(--good) 12%, transparent);
}
.badge-warn {
  color: var(--warn);
  border-color: color-mix(in srgb, var(--warn) 45%, transparent);
  background: color-mix(in srgb, var(--warn) 12%, transparent);
}
.badge-off {
  color: var(--bad);
  border-color: color-mix(in srgb, var(--bad) 45%, transparent);
  background: color-mix(in srgb, var(--bad) 12%, transparent);
}
.block-banner {
  border: 1px solid color-mix(in srgb, var(--bad) 40%, transparent);
  background: color-mix(in srgb, var(--bad) 8%, transparent);
  border-radius: 10px;
  padding: 12px 14px;
}
.block-title {
  font-weight: 700;
  color: var(--bad);
  font-size: 13.5px;
  margin-bottom: 6px;
}
.block-banner ul {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--ink-2);
}
.drift-box {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px 14px;
  background: var(--field);
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--ink-2);
}
.drift-box p {
  margin: 0 0 6px;
}
.drift-box p:last-child {
  margin-bottom: 0;
}
.drift-box b {
  color: var(--ink-1);
  font-family: var(--mono);
}
.muted {
  color: var(--ink-3);
  font-size: 12px;
}
.hero {
  display: grid;
  grid-template-columns: minmax(240px, 1.1fr) 1fr;
  gap: 12px;
}
.hero-main {
  border-radius: 12px;
  padding: 14px 18px;
  background: radial-gradient(120% 140% at 0% 0%, rgba(14, 140, 163, 0.18), rgba(13, 22, 40, 0.6) 60%);
  border: 1px solid color-mix(in srgb, var(--ch1, #0e8ca3) 35%, var(--border));
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.hero-main.delta-pi {
  background: radial-gradient(120% 140% at 0% 0%, rgba(185, 122, 18, 0.2), rgba(13, 22, 40, 0.6) 60%);
  border-color: color-mix(in srgb, #b97a12 40%, var(--border));
}
.hero-label {
  font-size: 11.5px;
  color: var(--ink-3);
}
.hero-value {
  font-family: var(--mono);
  font-size: 40px;
  font-weight: 700;
  color: var(--ink-1);
  line-height: 1.1;
  letter-spacing: -0.02em;
}
.hero-value i {
  font-style: normal;
  font-size: 22px;
  color: var(--ink-3);
  margin-left: 2px;
}
.hero-sub {
  font-family: var(--mono);
  font-size: 11px;
  color: var(--ink-3);
}
.hero-lead {
  border-radius: 12px;
  padding: 14px 16px;
  background: var(--field);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8px;
}
.lead-arrow {
  font-size: 14px;
  font-weight: 700;
  color: var(--ink-1);
}
.lead-1 .lead-arrow {
  color: var(--ch1-bright, #3fc6d8);
}
.lead-2 .lead-arrow {
  color: var(--ch2-bright, #e8b04b);
}
.hero-lead p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--ink-2);
}
.warn-line {
  font-size: 12px;
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 9%, transparent);
  border: 1px solid color-mix(in srgb, var(--warn) 35%, transparent);
  border-radius: 8px;
  padding: 8px 12px;
  line-height: 1.6;
}
.sub-title {
  font-size: 13px;
  font-weight: 650;
  color: var(--ink-1);
  margin: 4px 0 2px;
}
.table-scroll {
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: 10px;
}
.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  min-width: 640px;
}
.data-table th {
  text-align: left;
  font-size: 11px;
  font-weight: 600;
  color: var(--ink-3);
  padding: 8px 10px;
  background: rgba(255, 255, 255, 0.03);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.data-table td {
  padding: 7px 10px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.1);
  color: var(--ink-2);
  vertical-align: middle;
}
.data-table tr:last-child td {
  border-bottom: none;
}
.mono {
  font-family: var(--mono);
  white-space: nowrap;
}
.strong {
  font-weight: 700;
  color: var(--ink-1);
}
.c1 {
  color: var(--ch1-bright, #3fc6d8) !important;
}
.c2 {
  color: var(--ch2-bright, #e8b04b) !important;
}
.ok {
  color: var(--good);
}
.warn {
  color: var(--warn);
}
.dim {
  color: var(--ink-3);
}
.idx {
  display: block;
  font-size: 10px;
  color: var(--ink-3);
  opacity: 0.8;
}
.empty-row {
  text-align: center;
  color: var(--ink-3);
  padding: 18px !important;
}
.formula-note {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.8;
  color: var(--ink-3);
}
.formula-note code {
  font-family: var(--mono);
  color: var(--ink-2);
  background: var(--field);
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 11px;
}
.geo-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}
.geo-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 12px;
  background: var(--field);
}
.geo-main {
  border-color: color-mix(in srgb, #86efac 35%, var(--border));
  background: color-mix(in srgb, #86efac 7%, var(--field));
}
.geo-k {
  font-size: 11px;
  color: var(--ink-3);
}
.geo-v {
  font-family: var(--mono);
  font-size: 13px;
  color: var(--ink-1);
}
.geo-v.big {
  font-size: 22px;
  font-weight: 700;
  color: #86efac;
}
.geo-f {
  font-size: 11px;
  line-height: 1.6;
  color: var(--ink-3);
}
.geo-f b {
  color: #86efac;
  font-family: var(--mono);
}
.sample-read-summary {
  border-top: 1px dashed var(--border);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.srs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.sample-read-summary p {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.8;
  color: var(--ink-2);
}
.note-list {
  margin: 4px 0 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--warn);
}
@media (max-width: 1100px) {
  .phase-card {
    grid-column: span 1;
  }
  .hero,
  .geo-grid {
    grid-template-columns: 1fr;
  }
}
</style>

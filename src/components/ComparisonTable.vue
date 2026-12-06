<script setup lang="ts">
import { computed } from 'vue'
import type { BikeSetup, SpeedUnit } from '../domain/types'
import { bigJumps, comparisonCsv, comparisonRows, overlappingRatios, speedKmh } from '../domain/gears'

const props = defineProps<{
  setup: BikeSetup
  wheelMm: number
  cadenceRpm: number
  unit: SpeedUnit
  /** 是否有另一辆车一起导出 */
  second?: { setup: BikeSetup; wheelMm: number } | null
  /** 大跨度阈值 %, 默认 15 */
  jumpPct?: number
}>()

const unitLabel = computed(() => (props.unit === 'kmh' ? 'km/h' : 'mph'))

const rows = computed(() => comparisonRows(props.setup, props.wheelMm, props.cadenceRpm))

const speedOf = (m: number) => (props.unit === 'kmh' ? m : m / 1.609344)

/** 用传动比跨度阈值找大跨度和重叠 */
const jumps = computed(() => (props.jumpPct !== undefined ? bigJumps(rows.value, props.jumpPct) : bigJumps(rows.value, 15)))
const overlaps = computed(() => overlappingRatios(rows.value, 2.5))

const rows2 = computed(() => (props.second ? comparisonRows(props.second.setup, props.second.wheelMm, props.cadenceRpm) : null))

/** 参与重叠的档, 用于表内标记 */
const overlapKeys = computed(() => {
  const set = new Set<string>()
  for (const o of overlaps.value) {
    set.add(`${o.a.ringIndex}-${o.a.cogIndex}`)
    set.add(`${o.b.ringIndex}-${o.b.cogIndex}`)
  }
  return set
})

/** 相邻跨度达到阈值的大跨度档 */
const jumpKeys = computed(() => {
  const set = new Set<string>()
  for (const j of jumps.value) set.add(`${j.upper.ringIndex}-${j.upper.cogIndex}`)
  return set
})

const keyOf = (g: { ringIndex: number; cogIndex: number }) => `${g.ringIndex}-${g.cogIndex}`

function download() {
  const parts: string[] = []
  const header = `# 换档对照表 — ${props.setup.name} | 轮周 ${props.wheelMm}mm | 参考踏频 ${props.cadenceRpm}rpm | 单位 ${unitLabel.value}\n`
  parts.push(header + comparisonCsv(rows.value, props.unit))
  if (rows2.value && props.second) {
    parts.push(`\n# ${props.second.setup.name} | 轮周 ${props.second.wheelMm}mm\n` + comparisonCsv(rows2.value, props.unit))
  }
  const blob = new Blob([parts.join('\n\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `换档对照_${props.setup.name}_${props.cadenceRpm}rpm.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}
</script>

<template>
<div class="card card-pad stack">
  <div class="section-title" style="margin-bottom: 0">
    <h2>换档对照</h2>
    <span class="small muted">{{ setup.name }} · {{ rows.length }} 个档位 · 参考踏频 {{ cadenceRpm }} rpm</span>
    <button class="btn btn-primary no-print" style="margin-left: auto" @click="download">
      下载对照表 (CSV){{ second ? ' · 含两辆车' : '' }}
    </button>
  </div>

  <div class="grid-2">
    <div class="banner banner-warn" style="flex-direction: column; gap: 6px">
      <strong>大跨度跳档 (同一前盘内相邻档 ≥{{ jumpPct ?? 15 }}%)</strong>
      <p v-if="!jumps.length" class="small" style="margin: 0">这套配置相邻档都在 15% 以内。</p>
      <ul v-else class="plain-list">
        <li v-for="j in jumps" :key="`${j.lower.ringIndex}-${j.lower.cogIndex}`">
          <span class="mono">{{ j.lower.ringTeeth }}/{{ j.lower.cogTeeth }}T → {{ j.upper.ringTeeth }}/{{ j.upper.cogTeeth }}T</span>
          · 跨度 {{ j.stepPct.toFixed(1) }}% · {{ speedOf(speedKmh(j.lower, cadenceRpm)).toFixed(1) }} → {{ speedOf(speedKmh(j.upper, cadenceRpm)).toFixed(1) }} {{ unitLabel }}
        </li>
      </ul>
    </div>
    <div class="banner banner-warn" style="flex-direction: column; gap: 6px">
      <strong>同传动比重叠 (不同前盘, 差 &lt;2.5%)</strong>
      <p v-if="!overlaps.length" class="small" style="margin: 0">这套配置没有跨盘重叠的齿比。</p>
      <ul v-else class="plain-list">
        <li v-for="(o, i) in overlaps.slice(0, 10)" :key="i">
          <span class="mono">{{ o.a.ringTeeth }}/{{ o.a.cogTeeth }}T = {{ o.a.ratio.toFixed(2) }}</span>
          与
          <span class="mono">{{ o.b.ringTeeth }}/{{ o.b.cogTeeth }}T = {{ o.b.ratio.toFixed(2) }}</span>
          · 差 {{ o.diffPct.toFixed(2) }}%
        </li>
      </ul>
    </div>
  </div>

  <div class="legend" aria-label="表格标记说明">
    <span><span class="swatch" style="background: var(--critical)"></span>红色加粗 = 相邻跨度 ≥15%</span>
    <span><span class="swatch" style="background: var(--series-3)"></span>绿色淡底 = 与其他前盘齿比重叠</span>
    <span><span class="swatch" style="background: var(--critical-soft); border: 1px solid var(--critical)"></span>淡红底 = 受限档</span>
  </div>
  <div class="table-wrap">
    <table aria-label="完整换档对照">
      <thead>
        <tr>
          <th>组合</th>
          <th>传动比</th>
          <th>每圈前进 m</th>
          <th>{{ cadenceRpm }} rpm 速度 {{ unitLabel }}</th>
          <th>比上一档跨度</th>
          <th>链条偏移</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="row in rows"
          :key="`${row.gear.ringIndex}-${row.gear.cogIndex}`"
          :class="{ 'is-restricted': row.gear.restricted, 'is-overlap': overlapKeys.has(keyOf(row.gear)) }"
        >
          <td class="mono">
            {{ row.gear.ringTeeth }}/{{ row.gear.cogTeeth }}T
            <span v-if="overlapKeys.has(keyOf(row.gear))" class="pill pill-overlap">重叠</span>
          </td>
          <td class="mono" :style="{ fontWeight: row.gear.ratio === Math.round(row.gear.ratio * 100) / 100 ? 700 : 400 }">{{ row.gear.ratio.toFixed(2) }}</td>
          <td class="mono">{{ row.gear.developmentM.toFixed(2) }}</td>
          <td class="mono">{{ speedOf(speedKmh(row.gear, cadenceRpm)).toFixed(1) }}</td>
          <td
            class="mono"
            :class="{ 'jump-cell': jumpKeys.has(keyOf(row.gear)) }"
            :style="{ color: jumpKeys.has(keyOf(row.gear)) ? 'var(--critical)' : 'inherit', fontWeight: jumpKeys.has(keyOf(row.gear)) ? 700 : 400 }"
          >
            {{ row.stepPct === null ? '—' : (row.stepPct >= 0 ? '+' : '') + row.stepPct.toFixed(1) + '%' }}
          </td>
          <td class="mono">{{ row.gear.chainlineMm.toFixed(1) }} mm<span v-if="row.gear.restricted" class="pill pill-critical" style="margin-left: 6px">受限</span></td>
        </tr>
      </tbody>
    </table>
  </div>

  <p class="small muted" style="margin: 0">
    打印/缩小截图时: 传动比和跨度保留两位小数, 受限行有淡红底和"受限"字样, 大跨度用红色加粗。
    下载的 CSV 与这张表同源, 可核对数值。
  </p>
</div>
</template>

<style scoped>
tr.is-overlap td {
  background: color-mix(in srgb, var(--series-3) 12%, transparent);
}
tr.is-overlap.is-restricted td {
  background: color-mix(in srgb, var(--critical-soft) 80%, var(--series-3) 12%);
}
.pill-overlap {
  background: color-mix(in srgb, var(--series-3) 18%, transparent);
  color: var(--series-3-ink);
}
.jump-cell {
  text-decoration: underline;
  text-decoration-thickness: 2px;
  text-underline-offset: 2px;
}
.plain-list {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 5px;
  font-size: 13px;
}
</style>

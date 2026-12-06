<script setup lang="ts">
import { computed } from 'vue'
import type { BikeSetup, SpeedUnit } from '../domain/types'
import { allGears, cadenceForSpeed, computeGear } from '../domain/gears'

const props = defineProps<{
  setup: BikeSetup
  wheelMm: number
  /** 目标速度下的参考踩法 */
  cadenceRpm: number
  /** 目标速度 (按显示单位) */
  speed: number
  unit: SpeedUnit
  tolerancePct: number
}>()

const ringColors = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)']

interface RingGroup {
  ringIndex: number
  ringTeeth: number
  color: string
  rows: {
    gear: ReturnType<typeof computeGear>
    exact: number
    min: number
    max: number
    same: boolean
    close: boolean
    restricted: boolean
  }[]
  /** 这一套齿片在该速度下的踏频总区间 */
  spanMin: number
  spanMax: number
}

const groups = computed<RingGroup[]>(() => {
  const gears = allGears(props.setup, props.wheelMm)
  return props.setup.chainrings.map((ring, ringIndex) => {
    const rows = gears
      .filter((g) => g.ringIndex === ringIndex)
      .map((g) => {
        const exact = cadenceForSpeed(g, props.speed, props.unit)
        const min = exact * (1 - props.tolerancePct / 100)
        const max = exact * (1 + props.tolerancePct / 100)
        const same = Math.abs(exact - props.cadenceRpm) <= props.cadenceRpm * (props.tolerancePct / 100) + 1e-9
        const close =
          !same && Math.abs(exact - props.cadenceRpm) <= props.cadenceRpm * (props.tolerancePct * 2 / 100) + 1e-9
        return { gear: g, exact, min, max, same, close, restricted: g.restricted }
      })
      .sort((a, b) => a.exact - b.exact)
    return {
      ringIndex,
      ringTeeth: ring.teeth,
      color: ringColors[ringIndex % ringColors.length],
      rows,
      spanMin: Math.min(...rows.map((r) => r.exact)),
      spanMax: Math.max(...rows.map((r) => r.exact)),
    }
  })
})

const allRows = computed(() => groups.value.flatMap((g) => g.rows))
const exactRows = computed(() => allRows.value.filter((r) => r.same).sort((a, b) => a.exact - b.exact))
const closeRows = computed(() =>
  allRows.value
    .filter((r) => r.close)
    .sort((a, b) => Math.abs(a.exact - props.cadenceRpm) - Math.abs(b.exact - props.cadenceRpm)),
)

const maxCadence = computed(() => {
  const max = Math.max(...allRows.value.map((r) => r.max), props.cadenceRpm * 1.1)
  return Math.ceil(max / 20) * 20
})
const axisStep = computed(() => (maxCadence.value > 180 ? 40 : maxCadence.value > 120 ? 30 : 20))
const ticks = computed(() => {
  const out: number[] = []
  for (let v = 0; v <= maxCadence.value; v += axisStep.value) out.push(v)
  return out
})
const pct = (v: number) => (v / maxCadence.value) * 100
const windowL = computed(() => pct(props.cadenceRpm * (1 - props.tolerancePct / 100)))
const windowW = computed(() => pct(props.cadenceRpm * 2 * props.tolerancePct / 100))

const unitLabel = computed(() => (props.unit === 'kmh' ? 'km/h' : 'mph'))

</script>

<template>
<div class="stack">
  <div class="banner" :class="exactRows.length ? 'banner-good' : 'banner-warn'">
    <span aria-hidden="true">{{ exactRows.length ? '✓' : '!' }}</span>
    <div>
      <strong>{{ speed.toFixed(1) }} {{ unitLabel }}</strong> 下, 如果按
      <strong>{{ cadenceRpm }} rpm</strong> 踩, 容差 ±{{ tolerancePct }}% 内
      <strong>{{ exactRows.length }}</strong> 个档位刚好同速,
      另有 <strong>{{ closeRows.length }}</strong> 个只是接近。
      <template v-if="exactRows.length">
        <span
          v-for="r in exactRows"
          :key="`${r.gear.ringIndex}-${r.gear.cogIndex}`"
          class="pill"
          :class="r.restricted ? 'pill-warn' : 'pill-good'"
          style="margin-left: 6px"
        >
          {{ r.gear.ringTeeth }}/{{ r.gear.cogTeeth }}T · {{ r.exact.toFixed(0) }} rpm{{ r.restricted ? ' · 受限' : '' }}
        </span>
      </template>
    </div>
  </div>

  <div class="chart">
    <div class="chart-head">
      <span class="stat-label">每套齿片一组: 区间是该档 ±{{ tolerancePct }}% 的踏频范围, 竖线是精确值</span>
      <span class="small muted">虚线窗口 = {{ cadenceRpm }} rpm ±{{ tolerancePct }}%</span>
    </div>

    <div class="axis-row">
      <span class="axis-spacer" />
      <div class="axis">
        <span v-for="t in ticks" :key="t" class="tick" :style="{ left: pct(t) + '%' }">{{ t }}</span>
      </div>
      <span class="axis-spacer" />
    </div>

    <div class="window-guide" :style="{ left: `calc(66px + (100% - 108px) * ${windowL / 100})`, width: `calc((100% - 108px) * ${windowW / 100})` }" />

    <div v-for="group in groups" :key="group.ringIndex" class="group">
      <div class="group-head">
        <span class="swatch" :style="{ background: group.color }" />
        <strong>{{ group.ringTeeth }}T 这一套</strong>
        <span class="small muted">
          该速度下整组需要 {{ group.spanMin.toFixed(0) }}–{{ group.spanMax.toFixed(0) }} rpm
        </span>
      </div>
      <div
        v-for="r in group.rows"
        :key="`${r.gear.ringIndex}-${r.gear.cogIndex}`"
        class="row"
        :class="{ same: r.same, close: r.close, restricted: r.restricted }"
      >
        <span class="row-label mono" :title="`${r.gear.ringTeeth}/${r.gear.cogTeeth}T`">
          {{ r.gear.ringTeeth }}/{{ r.gear.cogTeeth }}T
        </span>
        <div class="track">
          <div class="band" :style="{ left: pct(r.min) + '%', width: Math.max(0.8, pct(r.max - r.min)) + '%', background: group.color }" />
          <div class="exact" :style="{ left: pct(r.exact) + '%', background: group.color }" />
          <span v-if="r.same" class="tag tag-good">同速</span>
          <span v-else-if="r.close" class="tag tag-close">接近</span>
        </div>
        <span class="row-value mono" :class="{ strong: r.same || r.close }">{{ r.exact.toFixed(0) }}</span>
      </div>
    </div>
  </div>

  <div class="grid-2">
    <div class="card card-pad">
      <div class="section-title"><h3>刚好同速 ({{ exactRows.length }})</h3></div>
      <ul v-if="exactRows.length" class="plain-list">
        <li v-for="r in exactRows" :key="`${r.gear.ringIndex}-${r.gear.cogIndex}`">
          <span class="mono">{{ r.gear.ringTeeth }}/{{ r.gear.cogTeeth }}T</span>
          · 传动比 {{ r.gear.ratio.toFixed(2) }} · 需 {{ r.exact.toFixed(1) }} rpm
          ({{ r.exact >= cadenceRpm ? '+' : '' }}{{ (r.exact - cadenceRpm).toFixed(1) }})
          <span v-if="r.restricted" class="pill pill-warn">受限</span>
        </li>
      </ul>
      <p v-else class="muted small">这个速度下没有档位落在 ±{{ tolerancePct }}% 内, 看右侧接近档。</p>
    </div>
    <div class="card card-pad">
      <div class="section-title"><h3>只是接近 ({{ closeRows.length }})</h3></div>
      <ul v-if="closeRows.length" class="plain-list">
        <li v-for="r in closeRows" :key="`${r.gear.ringIndex}-${r.gear.cogIndex}`">
          <span class="mono">{{ r.gear.ringTeeth }}/{{ r.gear.cogTeeth }}T</span>
          · 需 {{ r.exact.toFixed(1) }} rpm · 差 {{ Math.abs(r.exact - cadenceRpm).toFixed(1) }} rpm
          ({{ (Math.abs(r.exact / cadenceRpm - 1) * 100).toFixed(1) }}%)
          <span v-if="r.restricted" class="pill pill-warn">受限</span>
        </li>
      </ul>
      <p v-else class="muted small">没有只是接近的档位。</p>
    </div>
  </div>

  <p class="small muted" style="margin: 0">
    判定: 某档需要的踏频落在 {{ cadenceRpm }} rpm ±{{ tolerancePct }}% 内 = 刚好同速; 落在 ±{{ (tolerancePct * 2).toFixed(1) }}% 内但不在前者 = 只是接近。
  </p>
</div>
</template>

<style scoped>
.chart {
  border: 1px solid var(--hairline);
  border-radius: 8px;
  padding: 12px 14px 14px;
  background: var(--surface);
  position: relative;
}
.chart-head {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}
.axis-row {
  display: grid;
  grid-template-columns: 66px minmax(0, 1fr) 42px;
  gap: 8px;
}
.axis {
  position: relative;
  height: 16px;
  border-bottom: 1px solid var(--line);
}
.tick {
  position: absolute;
  transform: translateX(-50%);
  top: 0;
  font-size: 11px;
  color: var(--muted);
}
.window-guide {
  position: absolute;
  top: 34px;
  bottom: 12px;
  border-left: 1px dashed var(--ink-2);
  border-right: 1px dashed var(--ink-2);
  background: color-mix(in srgb, var(--ink-2) 6%, transparent);
  pointer-events: none;
}
.group {
  margin-top: 10px;
}
.group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0 2px;
}
.rows {
  display: grid;
}
.row {
  display: grid;
  grid-template-columns: 66px minmax(0, 1fr) 42px;
  align-items: center;
  gap: 8px;
  padding: 1px 0;
  border-radius: 4px;
}
.row.same {
  background: var(--good-soft);
}
.row.close {
  background: var(--warn-soft);
}
.row.restricted .row-label,
.row.restricted .row-value {
  color: var(--critical);
}
.row-label {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.row-value {
  font-size: 12px;
  text-align: right;
  color: var(--muted);
}
.row-value.strong {
  color: var(--ink);
  font-weight: 700;
}
.track {
  position: relative;
  height: 13px;
}
.band {
  position: absolute;
  top: 4px;
  height: 6px;
  border-radius: 3px;
  opacity: 0.42;
}
.exact {
  position: absolute;
  top: 1px;
  height: 11px;
  width: 2px;
}
.row.restricted .band {
  opacity: 0.28;
}
.row.restricted .exact {
  outline: 1px solid var(--critical);
}
.tag {
  position: absolute;
  right: 2px;
  top: 50%;
  transform: translateY(-50%);
  font-size: 10px;
  font-weight: 700;
}
.tag-good {
  color: var(--good-ink);
}
.tag-close {
  color: #7a5a00;
}
@media (prefers-color-scheme: dark) {
  .tag-close {
    color: #f6cd6d;
  }
}
.plain-list {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 5px;
  font-size: 14px;
}
</style>

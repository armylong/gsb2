<script setup lang="ts">
import { computed } from 'vue'
import { SETUPS } from './domain/data'
import type { BikeSetup, GearSelection } from './domain/types'
import {
  allGears,
  bigJumps,
  cadenceBandForSpeed,
  comparisonRows,
  computeGear,
  matchGearsAtSpeed,
  overlappingRatios,
  speedInUnit,
  speedKmh,
} from './domain/gears'
import { state, selectionFor, selectGear, selectGearFor, wheelFor } from './state'
import ControlPanel from './components/ControlPanel.vue'
import WheelDiagram from './components/WheelDiagram.vue'
import StatStrip from './components/StatStrip.vue'
import GearMatrix from './components/GearMatrix.vue'
import BandExplorer from './components/BandExplorer.vue'
import ShiftPlanner from './components/ShiftPlanner.vue'
import ComparePanel from './components/ComparePanel.vue'
import ComparisonTable from './components/ComparisonTable.vue'
import SpeedDiff from './components/SpeedDiff.vue'

const activeSetup = computed<BikeSetup>(() => SETUPS.find((s) => s.id === state.setupId) ?? SETUPS[0])
const activeWheel = computed(() => wheelFor(activeSetup.value.id))
const activeSelection = computed<GearSelection>(() => selectionFor(activeSetup.value.id))

const activeGear = computed(() =>
  computeGear(activeSetup.value, activeSelection.value.ringIndex, activeSelection.value.cogIndex, activeWheel.value),
)

const activeSpeedKmh = computed(() => speedKmh(activeGear.value, state.cadenceRpm))

/** 当前速度的显示值 (随单位切换) */
const activeSpeed = computed(() => speedInUnit(activeGear.value, state.cadenceRpm, state.speedUnit))

const nearestSpeed = computed(() => {
  let best = activeGear.value
  let bestDiff = Infinity
  for (const ringIndex of activeSetup.value.chainrings.map((_, i) => i)) {
    for (const cogIndex of activeSetup.value.cogs.map((_, i) => i)) {
      const g = computeGear(activeSetup.value, ringIndex, cogIndex, activeWheel.value)
      const diff = Math.abs(speedKmh(g, state.cadenceRpm) / activeSpeedKmh.value - 1)
      if (diff < bestDiff && !(ringIndex === activeSelection.value.ringIndex && cogIndex === activeSelection.value.cogIndex)) {
        bestDiff = diff
        best = g
      }
    }
  }
  return { gear: best, diffPct: bestDiff * 100 }
})

const band = computed(() =>
  matchGearsAtSpeed(
    activeSetup.value,
    state.speedUnit === 'kmh' ? state.targetSpeedKmh : state.targetSpeedKmh / 1.609344,
    state.speedUnit,
    state.cadenceRpm,
    activeWheel.value,
    state.tolerancePct,
  ),
)

const bandReferenceForSelection = computed(() =>
  cadenceBandForSpeed(
    activeGear.value,
    state.speedUnit === 'kmh' ? state.targetSpeedKmh : state.targetSpeedKmh / 1.609344,
    state.speedUnit,
    state.tolerancePct,
  ),
)

const compareSetup = computed<BikeSetup>(() => SETUPS.find((s) => s.id === state.compareSetupId) ?? SETUPS[1])

const planFrom = computed(() => state.planFromBySetup[activeSetup.value.id])
const planTo = computed(() => state.planToBySetup[activeSetup.value.id])

const fromSpeedKmh = computed(() => {
  const g = computeGear(activeSetup.value, planFrom.value.ringIndex, planFrom.value.cogIndex, activeWheel.value)
  return speedKmh(g, state.cadenceRpm)
})
const toSpeedKmh = computed(() => {
  const g = computeGear(activeSetup.value, planTo.value.ringIndex, planTo.value.cogIndex, activeWheel.value)
  return speedKmh(g, state.cadenceRpm)
})

function onSelect(sel: GearSelection) {
  selectGear(sel)
}

function setPlanFrom(sel: GearSelection) {
  state.planFromBySetup[activeSetup.value.id] = { ...sel }
}
function setPlanTo(sel: GearSelection) {
  state.planToBySetup[activeSetup.value.id] = { ...sel }
}

/** 顶部“当前档位”卡的当前档, 换档对照页面里用作“锁定车”的规格 */
const currentGearLabel = computed(() => `${activeGear.value.ringTeeth}/${activeGear.value.cogTeeth}T`)

const transportRestricted = computed(() => activeGear.value.restricted)

const compareTargetSelection = computed(() => selectionFor(state.compareSetupId))
const compareTargetWheel = computed(() => wheelFor(state.compareSetupId))
const compareSpecGear = computed(() =>
  computeGear(compareSetup.value, compareTargetSelection.value.ringIndex, compareTargetSelection.value.cogIndex, compareTargetWheel.value),
)
const unitLabel = computed(() => (state.speedUnit === 'kmh' ? 'km/h' : 'mph'))

const second = computed(() => ({ setup: compareSetup.value, wheelMm: compareTargetWheel.value }))

/** 每套配置的教学点统计, 用于顶部概览 */
function teachingStats(setupId: string) {
  const setup = SETUPS.find((s) => s.id === setupId) ?? SETUPS[0]
  const rows = comparisonRows(setup, wheelFor(setup.id), 80)
  return {
    jumps: bigJumps(rows, 15),
    overlaps: overlappingRatios(rows, 2.5),
    restricted: allGears(setup, wheelFor(setup.id)).filter((g) => g.restricted).length,
  }
}
</script>

<template>
<div class="app">
  <header class="masthead">
    <div class="card card-pad" style="flex: none">
      <h1>修车课 · 齿比与换档练习</h1>
      <p>选前盘、后飞轮、轮周和踏频, 看清同一速度下哪几档接得上; 换档跨过受限档时, 过程会逐步写出来。</p>
      <div class="legend" style="margin-top: 10px">
        <span v-for="tag in activeSetup.teachingTags" :key="tag" class="pill pill-warn">{{ tag }}</span>
      </div>
    </div>
    <div style="flex: 1; min-width: 280px">
      <SpeedDiff
        :from-speed-kmh="fromSpeedKmh"
        :to-speed-kmh="toSpeedKmh"
        :wheel-mm="activeWheel"
        :unit="state.speedUnit"
        :cadence-for-target="bandReferenceForSelection.exact"
      />
    </div>
  </header>

  <div class="grid-main" style="margin-bottom: 16px">
    <ControlPanel />
    <main class="stack">
      <section class="card card-pad stack">
        <div class="section-title" style="margin-bottom: 0">
          <h2>当前档位</h2>
          <span class="small muted">{{ activeSetup.name }}</span>
          <span v-if="transportRestricted" class="pill pill-critical">受限档 · 链条偏斜超过 {{ activeSetup.chainlineLimitMm }}mm</span>
        </div>
        <div class="grid-2" style="align-items: start">
          <div class="stack" style="gap: 10px">
            <WheelDiagram
              :setup="activeSetup"
              :ring-index="activeSelection.ringIndex"
              :cog-index="activeSelection.cogIndex"
              :offset-ratio="activeGear.chainlineMm / activeSetup.chainlineLimitMm"
              :restricted="activeGear.restricted"
            />
            <div v-if="transportRestricted" class="banner banner-critical">
              <span aria-hidden="true">!</span>
              <div>
                这个组合链条横向错开 {{ activeGear.chainlineMm.toFixed(1) }}mm, 超过 {{ activeSetup.chainlineLimitMm }}mm 上限。
                只能短促通过, 长期用力会磨链条、伤飞轮。把前盘/飞轮往同侧调一格就能回到安全区。
              </div>
            </div>
          </div>
          <div class="stack" style="gap: 12px">
            <StatStrip
              :ratio="activeGear.ratio"
              :development-m="activeGear.developmentM"
              :speed="activeSpeed"
              :unit="state.speedUnit"
              :cadence-rpm="state.cadenceRpm"
              :chainline-mm="activeGear.chainlineMm"
              :chainline-limit-mm="activeSetup.chainlineLimitMm"
            />
            <div class="card card-pad" style="padding: 12px 14px">
              <div class="stat-label">下一个相近速度的档 (同一踏频)</div>
              <div class="stat-value" style="font-size: 20px">
                {{ nearestSpeed.gear.ringTeeth }}/{{ nearestSpeed.gear.cogTeeth }}T
                <span class="stat-unit">· 差 {{ nearestSpeed.diffPct.toFixed(1) }}%</span>
              </div>
              <div class="small muted">
                目标速度 {{ state.speedUnit === 'kmh' ? state.targetSpeedKmh.toFixed(1) + ' km/h' : (state.targetSpeedKmh / 1.609344).toFixed(1) + ' mph' }}
                下同速档 {{ band.exact.length }} 个, 接近档 {{ band.close.length }} 个。
              </div>
            </div>
            <GearMatrix
              :setup="activeSetup"
              :selection="activeSelection"
              :wheel-mm="activeWheel"
              :allow-restricted="state.allowRestricted"
              @select="onSelect"
            />
            <div class="no-print" style="display: flex; gap: 10px; align-items: center">
              <input id="unlock" type="checkbox" v-model="state.allowRestricted" />
              <label for="unlock" class="small">允许点受限档试一下 (会显示为什么受限)</label>
            </div>
          </div>
        </div>
      </section>

      <section class="card card-pad">
        <div class="section-title">
          <h2>同一速度: 谁接得上</h2>
          <span class="small muted">参考踏频 {{ state.cadenceRpm }} rpm, 目标速度 {{ state.speedUnit === 'kmh' ? state.targetSpeedKmh.toFixed(1) + ' km/h' : (state.targetSpeedKmh / 1.609344).toFixed(1) + ' mph' }}</span>
        </div>
        <BandExplorer
          :setup="activeSetup"
          :wheel-mm="activeWheel"
          :cadence-rpm="state.cadenceRpm"
          :speed="state.speedUnit === 'kmh' ? state.targetSpeedKmh : state.targetSpeedKmh / 1.609344"
          :unit="state.speedUnit"
          :tolerance-pct="state.tolerancePct"
        />
      </section>

      <section class="card card-pad">
        <div class="section-title">
          <h2>连续换档过程</h2>
          <span class="small muted">一次只拨一格, 跨过受限档会写出来</span>
        </div>
        <ShiftPlanner
          :setup="activeSetup"
          :wheel-mm="activeWheel"
          :cadence-rpm="state.cadenceRpm"
          :from="planFrom"
          :to="planTo"
          @update:from="setPlanFrom"
          @update:to="setPlanTo"
        />
      </section>

      <section class="card card-pad">
        <div class="section-title">
          <h2>两套规格对照</h2>
          <span class="small muted">锁住一辆车当前的速度或踩法, 去探索另一辆; 查不到满足档就把最近差多少留在屏幕上</span>
        </div>
        <ComparePanel
          :source-setup="activeSetup"
          :source-selection="activeSelection"
          :source-wheel-mm="activeWheel"
          :target-setup="compareSetup"
          :target-selection="compareTargetSelection"
          :target-wheel-mm="compareTargetWheel"
          :unit="state.speedUnit"
          :cadence-rpm="state.cadenceRpm"
          :tolerance-pct="state.tolerancePct"
          @select-target="(sel) => selectGearFor(state.compareSetupId, sel)"
        />
        <hr class="divider" />
        <div class="grid-2">
          <div class="stack" style="gap: 8px">
            <div class="section-title" style="margin: 0">
              <h3>A 车规格</h3>
              <span class="small muted">{{ activeSetup.name }} · 当前 {{ currentGearLabel }} · 轮周 {{ activeWheel }} mm</span>
            </div>
            <WheelDiagram
              :setup="activeSetup"
              :ring-index="activeSelection.ringIndex"
              :cog-index="activeSelection.cogIndex"
              :offset-ratio="activeGear.chainlineMm / activeSetup.chainlineLimitMm"
              :restricted="activeGear.restricted"
            />
            <div class="small muted">
          齿盘 {{ activeSetup.chainrings.map((r) => r.teeth + 'T').join(' / ') }} · 飞轮 {{ activeSetup.cogs.map((c) => c.teeth + 'T').join(' / ') }}
        </div>
        <div class="small muted">链条偏移上限 {{ activeSetup.chainlineLimitMm }}mm · 飞轮片间距 {{ activeSetup.cassetteSpacingMm }}mm · 轮周 {{ activeWheel }}mm</div>
          </div>
          <div class="stack" style="gap: 8px">
            <div class="section-title" style="margin: 0">
              <h3>B 车规格</h3>
              <span class="small muted">{{ compareSetup.name }} · 当前 {{ compareTargetSelection.ringIndex + 1 }} 号盘 / {{ compareSetup.cogs[compareTargetSelection.cogIndex].teeth }}T · 轮周 {{ compareTargetWheel }} mm</span>
            </div>
            <WheelDiagram
              :setup="compareSetup"
              :ring-index="compareTargetSelection.ringIndex"
              :cog-index="compareTargetSelection.cogIndex"
              :offset-ratio="compareSpecGear.chainlineMm / compareSetup.chainlineLimitMm"
              :restricted="compareSpecGear.restricted"
            />
            <div class="small muted">
              齿盘 {{ compareSetup.chainrings.map((r) => r.teeth + 'T').join(' / ') }} · 飞轮 {{ compareSetup.cogs.map((c) => c.teeth + 'T').join(' / ') }}
            </div>
            <div class="small muted">链条偏移上限 {{ compareSetup.chainlineLimitMm }}mm · 飞轮片间距 {{ compareSetup.cassetteSpacingMm }}mm · 轮周 {{ compareTargetWheel }}mm</div>
          </div>
        </div>
        <p class="small" style="margin: 12px 0 0">
          锁定值来自 A 车当前档 <strong>{{ currentGearLabel }}</strong>:
          {{ state.cadenceRpm }} rpm 下 <strong>{{ activeSpeed.toFixed(1) }} {{ unitLabel }}</strong>,
          换到 B 车上时若没有档位在容差内, 上方红框里保留最近档的踏频差 / 速度差。
          轮周可在左侧面板对 A 车微调; B 车轮周按{{ compareSetup.name }}内置值。
        </p>
      </section>
    </main>
  </div>

  <section class="card card-pad">
    <div class="section-title">
      <h2>内置配置覆盖的教学点</h2>
      <span class="small muted">大跨度跳档、同传动比重叠都在下面的对照表里标出来</span>
    </div>
    <div class="teach-grid">
      <div v-for="s in SETUPS" :key="s.id" class="teach-card" :class="{ active: s.id === state.setupId }">
        <div class="teach-head">
          <strong>{{ s.name }}</strong>
          <span v-if="s.id === state.setupId" class="pill pill-good">当前</span>
        </div>
        <div class="small muted" style="margin-bottom: 6px">{{ s.blurb }}</div>
        <div class="legend" style="margin-bottom: 8px">
          <span v-for="t in s.teachingTags" :key="t" class="pill pill-warn">{{ t }}</span>
        </div>
        <div class="small">
          <div><strong>大跨度跳档:</strong> {{ teachingStats(s.id).jumps.length }} 处</div>
          <div><strong>同传动比重叠:</strong> {{ teachingStats(s.id).overlaps.length }} 对</div>
          <div><strong>受限档:</strong> {{ teachingStats(s.id).restricted }} 个</div>
        </div>
      </div>
    </div>
  </section>

  <ComparisonTable
    :setup="activeSetup"
    :wheel-mm="activeWheel"
    :cadence-rpm="state.cadenceRpm"
    :unit="state.speedUnit"
    :second="state.exportBoth ? second : null"
  />

  <footer class="small muted" style="margin-top: 18px">
    数值口径: 速度 = 踏频(rpm)/60 × 传动比 × 轮周(m) × 3.6; 轮周是编好的教学值, 可在面板里调整。
    链条偏移 = 前盘中心线到飞轮片中心线的横向距离, 超过该车的上限即标为受限。
  </footer>
</div>
</template>

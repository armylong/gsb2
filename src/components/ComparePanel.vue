<script setup lang="ts">
import { computed } from 'vue'
import type { BikeSetup, GearSelection, SpeedUnit } from '../domain/types'
import { computeGear, compareSetups, speedInUnit } from '../domain/gears'
import { SETUPS } from '../domain/data'
import { state } from '../state'

const props = defineProps<{
  sourceSetup: BikeSetup
  sourceSelection: GearSelection
  sourceWheelMm: number
  targetSetup: BikeSetup
  targetSelection: GearSelection
  targetWheelMm: number
  unit: SpeedUnit
  cadenceRpm: number
  tolerancePct: number
}>()

const emit = defineEmits<{
  (e: 'select-target', value: GearSelection): void
}>()

const sourceGear = computed(() =>
  computeGear(props.sourceSetup, props.sourceSelection.ringIndex, props.sourceSelection.cogIndex, props.sourceWheelMm),
)

/** 锁定的数值就是源车“此刻”显示的速度与踏频; 未锁定时跟随源车实时变化 */
const liveSpeedKmh = computed(() => speedInUnit(sourceGear.value, props.cadenceRpm, 'kmh'))
const lockPoint = computed(() => {
  if (state.locked) {
    return { speedKmh: state.locked.speedKmh, cadence: state.locked.cadenceRpm, mode: state.locked.mode }
  }
  return { speedKmh: liveSpeedKmh.value, cadence: props.cadenceRpm, mode: state.compareMode }
})
const toDisplay = (kmh: number) => (props.unit === 'kmh' ? kmh : kmh / 1.609344)
const sourceSpeed = computed(() => toDisplay(lockPoint.value.speedKmh))

const result = computed(() =>
  compareSetups(
    sourceGear.value,
    props.targetSetup,
    props.targetWheelMm,
    lockPoint.value.mode,
    toDisplay(lockPoint.value.speedKmh),
    lockPoint.value.cadence,
    props.unit,
    props.tolerancePct,
  ),
)

const matches = computed(() =>
  result.value.matches.slice(0, 10),
)
const unitLabel = computed(() => (props.unit === 'kmh' ? 'km/h' : 'mph'))

const targetGear = computed(() =>
  computeGear(props.targetSetup, props.targetSelection.ringIndex, props.targetSelection.cogIndex, props.targetWheelMm),
)
const targetSpeedAtLock = computed(() => speedInUnit(targetGear.value, lockPoint.value.cadence, props.unit))

function toggleLock() {
  state.locked = state.locked
    ? null
    : { speedKmh: liveSpeedKmh.value, cadenceRpm: props.cadenceRpm, mode: state.compareMode }
}

function changeMode(mode: 'speed' | 'cadence') {
  state.compareMode = mode
  if (state.locked) state.locked = { ...state.locked, mode }
}

const lockText = computed(() =>
  lockPoint.value.mode === 'speed'
    ? `${state.locked ? '已锁定' : '跟随'}: 速度 ${sourceSpeed.value.toFixed(1)} ${unitLabel.value} + 踏频 ${lockPoint.value.cadence} rpm; 在 ${props.targetSetup.name} 上找需要的踏频仍落在 ±${props.tolerancePct}% 内的档。`
    : `${state.locked ? '已锁定' : '跟随'}: 踏频 ${lockPoint.value.cadence} rpm; 在 ${props.targetSetup.name} 上找速度落在 ${sourceSpeed.value.toFixed(1)} ±${props.tolerancePct}% ${unitLabel.value} 内的档。`,
)
</script>

<template>
<div class="stack">
  <div class="banner banner-warn" style="align-items: center">
    <div style="flex: 1">
      <strong>锁定:</strong> {{ lockText }}
    </div>
    <button class="btn" :class="state.locked ? 'btn-primary' : ''" @click="toggleLock">
      {{ state.locked ? '解除锁定' : '锁定当前值' }}
    </button>
  </div>

  <div class="grid-2">
    <div class="field">
      <label>另一辆车</label>
      <select class="control" v-model="state.compareSetupId">
        <option v-for="s in SETUPS" :key="s.id" :value="s.id" :disabled="s.id === sourceSetup.id">
          {{ s.name }}{{ s.id === sourceSetup.id ? ' (当前车)' : '' }}
        </option>
      </select>
    </div>
    <div class="field">
      <label>锁定方式</label>
      <div class="segmented" aria-label="锁定方式">
        <button :aria-pressed="lockPoint.mode === 'speed'" @click="changeMode('speed')">按速度</button>
        <button :aria-pressed="lockPoint.mode === 'cadence'" @click="changeMode('cadence')">按踩法</button>
      </div>
    </div>
  </div>

  <div class="card card-pad" style="padding: 12px 14px">
    <div class="grid-2">
      <div>
        <div class="stat-label">源车 {{ sourceSetup.name }}</div>
        <div class="stat-value">{{ sourceSpeed.toFixed(1) }}<span class="stat-unit"> {{ unitLabel }}</span></div>
        <div class="small muted">{{ sourceGear.ringTeeth }}/{{ sourceGear.cogTeeth }}T · {{ sourceGear.ratio.toFixed(2) }} · 踏频 {{ lockPoint.cadence }} rpm</div>
      </div>
      <div>
        <div class="stat-label">另一辆车当前档 {{ targetGear.ringTeeth }}/{{ targetGear.cogTeeth }}T</div>
        <div class="stat-value" :style="{ color: Math.abs(targetSpeedAtLock / sourceSpeed - 1) <= tolerancePct / 100 ? 'var(--good-ink)' : 'inherit' }">
          {{ targetSpeedAtLock.toFixed(1) }}<span class="stat-unit"> {{ unitLabel }}</span>
        </div>
        <div class="small muted">
          {{ lockPoint.cadence }} rpm 下 · 差 {{ Math.abs(targetSpeedAtLock - sourceSpeed).toFixed(2) }} {{ unitLabel }}
        </div>
      </div>
    </div>
  </div>

  <div class="banner" :class="matches.length ? 'banner-good' : 'banner-critical'">
    <span aria-hidden="true">{{ matches.length ? '✓' : '!' }}</span>
    <div>
      <strong v-if="matches.length">有 {{ result.matches.length }} 个档位满足锁定条件。</strong>
      <strong v-else>没有档位满足锁定条件; 把最近的差值留在这里:</strong>
      {{ result.gapText }}
      <p v-if="!matches.length" class="small" style="margin: 6px 0 0">
        最近档 {{ result.nearest.gear.ringTeeth }}/{{ result.nearest.gear.cogTeeth }}T ·
        该车传动比 {{ result.nearest.gear.ratio.toFixed(3) }} ·
        需要踏频 {{ result.nearest.cadenceForLockSpeed.toFixed(1) }} rpm ·
        {{ lockPoint.cadence }} rpm 下速度为 {{ result.nearest.speedAtLock.toFixed(1) }} {{ unitLabel }}。
      </p>
    </div>
  </div>

  <div class="table-wrap">
    <table aria-label="另一辆车上的候选档位">
      <thead>
        <tr>
          <th>档位</th>
          <th>传动比</th>
          <th>每圈 m</th>
          <th>达到锁定速度所需 rpm</th>
          <th>锁定踏频下速度</th>
          <th>差值</th>
          <th>链条偏移</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="m in result.candidates.slice(0, 14)"
          :key="`${m.gear.ringIndex}-${m.gear.cogIndex}`"
          :class="{
            'is-restricted': m.restricted,
            'is-current': m.gear.ringIndex === targetSelection.ringIndex && m.gear.cogIndex === targetSelection.cogIndex,
          }"
        >
          <td class="mono">
            {{ m.gear.ringTeeth }}/{{ m.gear.cogTeeth }}T
            <span v-if="m.ok" class="pill pill-good">满足</span>
            <span v-if="m.restricted" class="pill pill-critical">受限</span>
          </td>
          <td class="mono">{{ m.gear.ratio.toFixed(2) }}</td>
          <td class="mono">{{ m.gear.developmentM.toFixed(2) }}</td>
          <td class="mono">{{ m.cadenceForLockSpeed.toFixed(1) }}</td>
          <td class="mono">{{ m.speedAtLock.toFixed(1) }} {{ unitLabel }}</td>
          <td class="mono">
            {{ lockPoint.mode === 'speed'
              ? (m.cadenceGapRpm > 0 ? '+' : '') + m.cadenceGapRpm.toFixed(1) + ' rpm'
              : (m.speedGapPct > 0 ? '+' : '') + m.speedGapPct.toFixed(1) + '%' }}
          </td>
          <td class="mono">{{ m.gear.chainlineMm.toFixed(1) }} mm</td>
          <td>
            <button class="btn" style="padding: 4px 10px; font-size: 13px" @click="emit('select-target', { ringIndex: m.gear.ringIndex, cogIndex: m.gear.cogIndex })">
              用这档
            </button>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
  <p class="small muted" style="margin: 0">
    点“用这档”会把另一辆车的当前档切过去, 锁定值保持不变, 方便反复对照; 找不到满足档时, 上方的差值说明一直保留。
  </p>
</div>
</template>

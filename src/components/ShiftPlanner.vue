<script setup lang="ts">
import { computed } from 'vue'
import type { BikeSetup, GearSelection } from '../domain/types'
import { computeGear, planShift, speedKmh } from '../domain/gears'

const props = defineProps<{
  setup: BikeSetup
  wheelMm: number
  cadenceRpm: number
  from: GearSelection
  to: GearSelection
}>()

const emit = defineEmits<{
  (e: 'update:from', value: GearSelection): void
  (e: 'update:to', value: GearSelection): void
}>()

const plan = computed(() => planShift(props.setup, props.from, props.to, props.wheelMm, props.cadenceRpm))

const fromGear = computed(() => computeGear(props.setup, props.from.ringIndex, props.from.cogIndex, props.wheelMm))
const toGear = computed(() => computeGear(props.setup, props.to.ringIndex, props.to.cogIndex, props.wheelMm))

function options() {
  return props.setup.cogs.map((c, i) => ({ ...c, i }))
}

function parse(ev: Event): GearSelection {
  const raw = (ev.target as HTMLSelectElement).value
  const [r, c] = raw.split('-').map(Number)
  return { ringIndex: r, cogIndex: c }
}

const restrictedSet = computed(() => new Set(plan.value.allRestricted.map((g) => `${g.ringIndex}-${g.cogIndex}`)))

/** 起点和目标可以选受限档 (用来演练"从受限档退回"), 但选项里明确标注 */
const selFrom = computed(() => `${props.from.ringIndex}-${props.from.cogIndex}`)
const selTo = computed(() => `${props.to.ringIndex}-${props.to.cogIndex}`)

function loadDemo(kind: 'crossing' | 'safe') {
  const demo = props.setup.shiftDemo[kind]
  emit('update:from', { ...demo.from })
  emit('update:to', { ...demo.to })
}
</script>

<template>
<div class="stack">
  <div class="no-print" style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center">
    <span class="small muted">示例:</span>
    <button class="btn" style="padding: 5px 12px; font-size: 13px" @click="loadDemo('crossing')">跨受限档的换档</button>
    <button class="btn" style="padding: 5px 12px; font-size: 13px" @click="loadDemo('safe')">全程安全的换档</button>
  </div>
  <div class="grid-2">
    <div class="field">
      <label>起点档</label>
      <select class="control" :value="selFrom" @change="emit('update:from', parse($event))">
        <template v-for="(ring, r) in setup.chainrings" :key="ring.id + 'grp'">
          <option
            v-for="c in options()"
            :key="`${r}-${c.i}`"
            :value="`${r}-${c.i}`"
                        :aria-restricted="restrictedSet.has(`${r}-${c.i}`)"
          >
            {{ ring.teeth }}/{{ c.teeth }}T{{ restrictedSet.has(`${r}-${c.i}`) ? ' (受限, 不可长期骑)' : '' }}
          </option>
        </template>
      </select>
      <p class="small muted" style="margin: 2px 0 0">
        {{ fromGear.ringTeeth }}/{{ fromGear.cogTeeth }}T · {{ speedKmh(fromGear, cadenceRpm).toFixed(1) }} km/h
      </p>
    </div>
    <div class="field">
      <label>目标档</label>
      <select class="control" :value="selTo" @change="emit('update:to', parse($event))">
        <template v-for="(ring, r) in setup.chainrings" :key="ring.id + 'grp2'">
          <option
            v-for="c in options()"
            :key="`${r}-${c.i}`"
            :value="`${r}-${c.i}`"
                        :aria-restricted="restrictedSet.has(`${r}-${c.i}`)"
          >
            {{ ring.teeth }}/{{ c.teeth }}T{{ restrictedSet.has(`${r}-${c.i}`) ? ' (受限)' : '' }}
          </option>
        </template>
      </select>
      <p class="small muted" style="margin: 2px 0 0">
        {{ toGear.ringTeeth }}/{{ toGear.cogTeeth }}T · {{ speedKmh(toGear, cadenceRpm).toFixed(1) }} km/h
      </p>
    </div>
  </div>

  <div class="banner" :class="plan.restrictedVisited.length ? 'banner-critical' : 'banner-good'">
    <span aria-hidden="true">{{ plan.restrictedVisited.length ? '!' : '✓' }}</span>
    <div>
      <strong>共 {{ plan.steps.length }} 步</strong> ({{ plan.strategy === 'front-first' ? '先前盘、后飞轮' : '先飞轮、后前盘' }}), 到
      {{ plan.end.ringTeeth }}/{{ plan.end.cogTeeth }}T。
      {{ plan.note }}
      <template v-if="plan.restrictedVisited.length">
        中间跨过/落到的受限档已经逐步写出原因; 受限档之所以受限, 是因为链条斜拉伤链条和飞轮。
      </template>
      <div v-if="plan.warning" class="small" style="margin-top: 6px">
        <strong>注意:</strong> {{ plan.warning }}
      </div>
    </div>
  </div>

  <div class="table-wrap">
    <table aria-label="换档过程">
      <thead>
        <tr>
          <th>步</th>
          <th>做了什么</th>
          <th>到档</th>
          <th>传动比</th>
          <th>每圈 m</th>
          <th>该档速度</th>
          <th>链条偏移</th>
          <th>状态 / 原因</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="step in plan.steps"
          :key="step.index"
          :class="{ 'is-restricted': step.toRestricted, 'is-current': step.index === plan.steps.length - 1 }"
        >
          <td class="mono">{{ step.index + 1 }}</td>
          <td>{{ step.direction }}</td>
          <td class="mono">{{ step.to.ringTeeth }}/{{ step.to.cogTeeth }}T</td>
          <td class="mono">{{ step.to.ratio.toFixed(2) }}</td>
          <td class="mono">{{ step.to.developmentM.toFixed(2) }}</td>
          <td class="mono">{{ plan.stepSpeeds[step.index + 1].toFixed(1) }} km/h</td>
          <td class="mono">{{ step.to.chainlineMm.toFixed(1) }} / {{ setup.chainlineLimitMm }} mm</td>
          <td>
            <span v-if="step.toRestricted" class="pill pill-critical">受限</span>
            <span v-if="step.toRestricted">{{ step.to.ringTeeth }}T 与 {{ step.to.cogTeeth }}T 错开 {{ step.to.chainlineMm.toFixed(1) }}mm, 超过 {{ setup.chainlineLimitMm }}mm; 只能滑行或短促通过。</span>
            <span v-else class="muted">正常</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <div v-if="plan.restrictedVisited.length" class="card card-pad">
    <div class="section-title"><h3>这次路线跨过的受限档</h3></div>
    <ul class="plain-list">
      <li v-for="g in plan.restrictedVisited" :key="`${g.ringIndex}-${g.cogIndex}`">
        <span class="mono">{{ g.ringTeeth }}/{{ g.cogTeeth }}T</span> — 链条偏移 {{ g.chainlineMm.toFixed(1) }}mm,
        比 {{ setup.chainlineLimitMm }}mm 上限多 {{ (g.chainlineMm - setup.chainlineLimitMm).toFixed(1) }}mm。
        <span class="muted">在连续换档中只能短促经过, 不能在这一档发力。</span>
      </li>
    </ul>
  </div>

  <div v-if="plan.restrictedAvoided.length" class="card card-pad">
    <div class="section-title"><h3>整车另外的受限档 (本路线未经过)</h3></div>
    <p class="small muted" style="margin: 0 0 8px">
      这些组合链条同样过斜, 但本次只换到 {{ plan.end.ringTeeth }}/{{ plan.end.cogTeeth }}T, 没有碰到。换档时应该绕开它们。
    </p>
    <div class="legend">
      <span v-for="g in plan.restrictedAvoided" :key="`${g.ringIndex}-${g.cogIndex}`" class="pill pill-warn">
        {{ g.ringTeeth }}/{{ g.cogTeeth }}T · {{ g.chainlineMm.toFixed(1) }}mm
      </span>
    </div>
  </div>
</div>
</template>

<style scoped>
.plain-list {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 6px;
  font-size: 14px;
}
</style>

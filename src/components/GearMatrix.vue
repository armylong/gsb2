<script setup lang="ts">
import { computed } from 'vue'
import type { BikeSetup, GearSelection } from '../domain/types'
import { computeGear } from '../domain/gears'

const props = defineProps<{
  setup: BikeSetup
  selection: GearSelection
  wheelMm: number
  /** 允许点受限档试骑: 受控的"限制解除" */
  allowRestricted: boolean
}>()

const emit = defineEmits<{ select: [selection: GearSelection] }>()

const gear = computed(() => computeGear(props.setup, props.selection.ringIndex, props.selection.cogIndex, props.wheelMm))

function choose(ringIndex: number, cogIndex: number) {
  emit('select', { ringIndex, cogIndex })
}

function restrictedReason(ringIndex: number, cogIndex: number): string {
  const ring = props.setup.chainrings[ringIndex]
  const cog = props.setup.cogs[cogIndex]
  return `${ring.teeth}T 前盘与 ${cog.teeth}T 飞轮横向错开 ${Math.abs(ring.chainlineMm - cog.chainlineMm).toFixed(1)}mm, 超过 ${props.setup.chainlineLimitMm}mm 上限`
}

const cogMatrix = computed(() =>
  props.setup.cogs.map((cog, c) => ({
    cog,
    cells: props.setup.chainrings.map((ring, r) => {
      const g = computeGear(props.setup, r, c, props.wheelMm)
      return { ring, ringIndex: r, cogIndex: c, gear: g, isCurrent: r === props.selection.ringIndex && c === props.selection.cogIndex }
    }),
  })),
)
</script>

<template>
<div class="stack">
  <div class="table-wrap">
    <table aria-label="齿比组合矩阵: 行是飞轮, 列是前盘">
      <thead>
        <tr>
          <th>飞轮 \ 前盘</th>
          <th v-for="ring in setup.chainrings" :key="ring.id">{{ ring.teeth }}T</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in cogMatrix" :key="row.cog.teeth">
          <th scope="row">{{ row.cog.teeth }}T</th>
          <td
            v-for="cell in row.cells"
            :key="cell.ring.id"
            :class="{ 'is-restricted': cell.gear.restricted, 'is-current': cell.isCurrent }"
          >
            <button
              class="gear-cell-inner"
              :class="{ restricted: cell.gear.restricted, current: cell.isCurrent }"
              :aria-label="`${cell.ring.teeth}/${cell.gear.cogTeeth} 组合, 传动比 ${cell.gear.ratio.toFixed(2)}, 链条偏移 ${cell.gear.chainlineMm.toFixed(1)}mm${cell.gear.restricted ? ', 受限' : ''}`"
              :disabled="cell.gear.restricted && !allowRestricted"
              :title="cell.gear.restricted ? restrictedReason(cell.ringIndex, cell.cogIndex) : `传动比 ${cell.gear.ratio.toFixed(2)}, 偏移 ${cell.gear.chainlineMm.toFixed(1)}mm`"
              @click="choose(cell.ringIndex, cell.cogIndex)"
            >
              <span class="mono">{{ cell.gear.ratio.toFixed(2) }}</span>
              <span v-if="cell.gear.restricted" class="restricted-mark">受限</span>
            </button>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
  <div class="legend">
    <span><span class="swatch" style="background: var(--series-1)"></span>当前档</span>
    <span><span class="swatch" style="background: var(--critical)"></span>链条偏移超限</span>
    <span v-if="!allowRestricted" class="muted">受限档需先打开“允许试一下受限档”</span>
  </div>
  <p class="small muted" style="margin: 0">
    以 {{ gear.ringTeeth }}T × {{ gear.cogTeeth }}T 为例: 偏移 {{ gear.chainlineMm.toFixed(1) }}mm{{ gear.restricted ? `, 超 ${setup.chainlineLimitMm}mm` : `, 在 ${setup.chainlineLimitMm}mm 以内` }}。
  </p>
</div>
</template>

<style scoped>
.gear-cell-inner {
  display: grid;
  gap: 2px;
  width: 100%;
  min-width: 54px;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface);
  font-size: 13px;
  text-align: center;
}
.gear-cell-inner:hover:not(:disabled) {
  border-color: var(--series-1);
}
.gear-cell-inner.restricted {
  border-color: color-mix(in srgb, var(--critical) 55%, transparent);
  background: var(--critical-soft);
  color: var(--critical);
}
.gear-cell-inner.restricted:disabled {
  cursor: not-allowed;
  opacity: 0.75;
}
.gear-cell-inner.current {
  outline: 2px solid var(--series-1);
  outline-offset: 1px;
}
.restricted-mark {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
</style>

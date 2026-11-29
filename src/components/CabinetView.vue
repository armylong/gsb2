<script setup lang="ts">
/**
 * 单视图（正面/侧面）的 SVG 示意绘制。
 * 零件只是简单矩形；选中蓝框、卡点红框脉冲、取出淡化、打开虚线位移。
 */
import { computed } from 'vue'
import type { CabinetDef, PartState, ViewKind } from '../engine/types'

const props = defineProps<{
  cabinet: CabinetDef
  view: ViewKind
  states: Record<string, PartState>
  selectedPartId: string | null
  blockerIds: string[]
}>()

const emit = defineEmits<{
  (e: 'select', partId: string): void
}>()

const KIND_FILL: Record<string, string> = {
  panel: '#d9b992',
  rail: '#9c6b3f',
  stile: '#8a5a34',
  shelf: '#c8a27a',
  door: '#b58152',
  flap: '#c08f5f',
}

const STATE_TAG: Record<PartState, string> = {
  installed: '装',
  open: '开',
  removed: '取',
}

const viewDef = computed(() => props.cabinet.views[props.view])

const drawnParts = computed(() =>
  props.cabinet.parts
    .map((p) => {
      const pv = p.views[props.view]
      if (!pv?.shape) return null
      const state = props.states[p.id] ?? 'installed'
      const shape = state === 'open' && pv.openShape ? pv.openShape : pv.shape!
      return { part: p, pv, state, shape }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null),
)

function isBlocker(id: string) {
  return props.blockerIds.includes(id)
}
</script>

<template>
  <div class="view-card">
    <div class="view-title">
      <span>{{ view === 'front' ? '正视图' : '侧视图' }}</span>
      <span class="muted">点形状选部件 · 红框=当前卡点</span>
    </div>
    <svg
      class="cabinet-svg"
      :viewBox="viewDef.viewBox"
      :width="viewDef.width"
      :height="viewDef.height"
      role="img"
      :aria-label="`${cabinet.name}${view === 'front' ? '正面' : '侧面'}示意图`"
    >
      <g
        v-for="item in drawnParts"
        :key="item.part.id"
        class="part"
        :class="{
          dimmed: item.state === 'removed',
          selected: selectedPartId === item.part.id,
          blocker: isBlocker(item.part.id),
          'state-open': item.state === 'open',
        }"
        @click="emit('select', item.part.id)"
      >
        <rect
          :x="item.shape.x"
          :y="item.shape.y"
          :width="item.shape.w"
          :height="item.shape.h"
          :rx="item.shape.rx ?? 2"
          :fill="KIND_FILL[item.part.kind]"
          :fill-opacity="item.state === 'removed' ? 0.18 : item.state === 'open' ? 0.55 : 0.92"
          :stroke="item.state === 'removed' ? '#b03a2e' : '#5c3d2e'"
          :stroke-width="1.2"
          :stroke-dasharray="item.state === 'removed' ? '4 3' : undefined"
        />
        <text
          v-if="item.pv.labelX != null && item.pv.labelY != null && item.state !== 'removed'"
          class="part-label"
          :x="item.pv.labelX"
          :y="item.pv.labelY"
        >
          {{ item.part.name }}
        </text>
        <text
          class="state-tag"
          :x="item.shape.x + item.shape.w - 8"
          :y="item.shape.y + 11"
          :fill="item.state === 'removed' ? '#b03a2e' : '#5c3d2e'"
        >
          {{ STATE_TAG[item.state] }}
        </text>
      </g>
    </svg>
  </div>
</template>

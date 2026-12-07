<script setup lang="ts">
import { computed } from 'vue'
import type { ColorKey, Frame, PatternDef } from '../types'
import { PALETTE } from '../domain/colors'

const props = withDefaults(
  defineProps<{
    pattern: PatternDef
    frame: Frame
    selectedIds?: string[]
    /** 显示区域编号 */
    showLabels?: boolean
    /** 细区是否描边加粗提示 */
    emphasizeThin?: boolean
    /** 额外高亮某些区域（如溯源、重排报告） */
    highlightIds?: string[]
    highlightClass?: string
    /** 鼠标悬浮反馈 */
    hoverId?: string | null
  }>(),
  {
    selectedIds: () => [],
    showLabels: true,
    emphasizeThin: false,
    highlightIds: () => [],
    highlightClass: 'hl-trace',
    hoverId: null,
  },
)

const stateById = computed(() => {
  const m = new Map(props.frame.regions.map((r) => [r.regionId, r]))
  return m
})

// 绘制顺序按几何覆盖关系：
// 六瓣花 = 瓣间细楔（整段扇区）垫底 → 花瓣盖在细楔上 → 外圈细弧最上层
const LAYER: Record<string, number> = {
  'f-wedge-': 0,
  'f-petal-': 1,
  'f-ring-': 2,
  'f-center': 2,
}
const orderedRegions = computed(() =>
  [...props.pattern.regions].sort((a, b) => {
    const la = Object.entries(LAYER).find(([prefix]) => a.id.startsWith(prefix))?.[1] ?? 1
    const lb = Object.entries(LAYER).find(([prefix]) => b.id.startsWith(prefix))?.[1] ?? 1
    return la - lb
  }),
)

function fillOf(regionId: string): string {
  const st = stateById.value.get(regionId)
  const key: ColorKey = st?.color ?? props.pattern.baseColor
  return PALETTE[key].hex
}

function isWaxed(regionId: string): boolean {
  return !!stateById.value.get(regionId)?.waxed
}

function labelFont(regionId: string): number {
  const region = props.pattern.regions.find((r) => r.id === regionId)
  if (!region) return 16
  if (region.group === '外圈细弧' || region.group === '交点小格') return 10
  if (region.group === '瓣间细楔') return 11
  if (region.thin) return 11
  return 18
}
</script>

<template>
  <svg viewBox="0 0 400 400" class="pattern-svg" role="img" :aria-label="pattern.name">
    <defs>
      <!-- 蜡层：斜线纹理，灰度打印仍可辨 -->
      <pattern id="wax-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="8" height="8" fill="rgba(255,255,255,0.55)" />
        <line x1="0" y1="0" x2="0" y2="8" stroke="#5a5a5a" stroke-width="2" />
      </pattern>
    </defs>

    <rect x="18" y="18" width="364" height="364" class="cloth-border" />

    <g v-for="region in orderedRegions" :key="region.id">
      <path
        :d="region.d"
        :data-region="region.id"
        :class="[
          'region-path',
          {
            selected: selectedIds.includes(region.id),
            thin: emphasizeThin && region.thin,
            hovered: hoverId === region.id,
          },
          highlightIds.includes(region.id) ? highlightClass : '',
        ]"
        :fill="fillOf(region.id)"
      />
      <!-- 蜡层覆盖在颜色之上，不改变底下已经留下的颜色 -->
      <path v-if="isWaxed(region.id)" :d="region.d" class="wax-overlay" fill="url(#wax-hatch)" />
      <text
        v-if="showLabels"
        :x="region.labelX"
        :y="region.labelY"
        :style="{ fontSize: labelFont(region.id) + 'px' }"
        class="region-label"
        text-anchor="middle"
        dominant-baseline="central"
      >
        {{ region.no }}
      </text>
    </g>
  </svg>
</template>

<style scoped>
.pattern-svg {
  width: 100%;
  height: 100%;
  display: block;
}
.cloth-border {
  fill: none;
  stroke: #8a8175;
  stroke-width: 2;
}
.region-path {
  stroke: #6f675c;
  stroke-width: 1;
  cursor: pointer;
  transition: filter 0.12s ease;
}
.region-path.thin {
  stroke-width: 1.6;
}
.region-path.selected {
  stroke: #c81e1e;
  stroke-width: 3;
  filter: drop-shadow(0 0 3px rgba(200, 30, 30, 0.65));
}
.region-path.hovered {
  filter: brightness(1.08);
}
.region-path.hl-trace {
  stroke: #0b6bcb;
  stroke-width: 3;
}
.region-path.hl-diff {
  stroke: #b85c00;
  stroke-width: 3;
  stroke-dasharray: 6 3;
}
.wax-overlay {
  pointer-events: none;
  opacity: 0.92;
}
.region-label {
  pointer-events: none;
  font-weight: 700;
  fill: #2b2620;
  paint-order: stroke;
  stroke: rgba(255, 255, 255, 0.85);
  stroke-width: 3px;
  stroke-linejoin: round;
}
</style>

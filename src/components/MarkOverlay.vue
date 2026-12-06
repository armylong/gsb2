<script setup lang="ts">
import { computed } from 'vue'
import type { Mark, Measure } from '../core/types'
import { buildScoreIndex } from '../core/engine'
import { markColor } from '../core/validation'
import {
  OVERLAY_H,
  arcPeakY,
  bracketLineY,
  cardCenterX,
  cardStepX,
  CARD_W,
  contentWidth,
} from '../core/layout'

const props = defineProps<{
  measures: Measure[]
  marks: Mark[]
  selectedMarkId: string | null
}>()

const emit = defineEmits<{
  (e: 'select-mark', id: string): void
}>()

const idx = computed(() => buildScoreIndex(props.measures))
const width = computed(() => contentWidth(props.measures.length))

interface BracketSeg {
  key: string
  markId: string
  color: string
  lane: number
  lo: number
  hi: number
  label: string
  title: string
}

interface ArcSeg {
  key: string
  markId: string
  color: string
  lane: number
  fromX: number
  toX: number
  label: string
  title: string
}

interface RenderMark {
  mark: Mark
  color: string
  depth: number
  outerLo: number
  outerHi: number
  valid: boolean
}

const renderMarks = computed<RenderMark[]>(() => {
  const order = idx.value
  return props.marks.map((mark) => {
    const ids =
      mark.kind === 'repeat'
        ? [mark.startId, mark.endId]
        : [mark.startId, mark.firstStartId, mark.firstEndId, mark.secondStartId, mark.secondEndId]
    const valid = ids.every((id) => order.indexOf(id) >= 0)
    const outerLo = order.indexOf(mark.startId)
    const outerHi =
      mark.kind === 'repeat' ? order.indexOf(mark.endId) : order.indexOf(mark.secondEndId)
    return { mark, color: markColor(props.marks, mark.id), depth: 0, outerLo, outerHi, valid }
  })
})

// 车道（嵌套深度）：包含本区间的其它记号越多，车道越高。
const withLanes = computed(() => {
  const list = renderMarks.value.filter((r) => r.valid && r.outerLo >= 0 && r.outerHi >= 0)
  return list.map((r) => {
    const depth = list.filter((o) => {
      if (o.mark.id === r.mark.id) return false
      return o.outerLo <= r.outerLo && r.outerHi <= o.outerHi &&
        (o.outerLo < r.outerLo || o.outerHi > r.outerHi)
    }).length
    return { ...r, depth }
  })
})

const brackets = computed<BracketSeg[]>(() => {
  const out: BracketSeg[] = []
  const order = idx.value
  for (const r of withLanes.value) {
    const { mark, color, depth } = r
    const lane = depth
    if (mark.kind === 'repeat') {
      const lo = order.indexOf(mark.startId)
      const hi = order.indexOf(mark.endId)
      out.push({
        key: `${mark.id}-span`,
        markId: mark.id,
        color,
        lane,
        lo,
        hi,
        label: `↻ ${mark.name} ${order.labelOf(mark.startId)}–${order.labelOf(mark.endId)}`,
        title: `简单反复「${mark.name}」：第 ${order.labelOf(mark.startId)} 小节到第 ${order.labelOf(mark.endId)} 小节，走完跳回起点再走一遍`,
      })
    } else {
      out.push({
        key: `${mark.id}-first`,
        markId: mark.id,
        color,
        lane,
        lo: order.indexOf(mark.firstStartId),
        hi: order.indexOf(mark.firstEndId),
        label: `①第一房 ${order.labelOf(mark.firstStartId)}–${order.labelOf(mark.firstEndId)}`,
        title: `「${mark.name}」第一房：第 ${order.labelOf(mark.firstStartId)}–${order.labelOf(mark.firstEndId)} 小节，仅第一遍走，末尾跳回反复起点`,
      })
      out.push({
        key: `${mark.id}-second`,
        markId: mark.id,
        color,
        lane,
        lo: order.indexOf(mark.secondStartId),
        hi: order.indexOf(mark.secondEndId),
        label: `②第二房 ${order.labelOf(mark.secondStartId)}–${order.labelOf(mark.secondEndId)}`,
        title: `「${mark.name}」第二房：第 ${order.labelOf(mark.secondStartId)}–${order.labelOf(mark.secondEndId)} 小节，第二遍跳过第一房后进入`,
      })
    }
  }
  return out
})

const arcs = computed<ArcSeg[]>(() => {
  const out: ArcSeg[] = []
  const order = idx.value
  for (const r of withLanes.value) {
    const { mark, color, depth } = r
    if (mark.kind === 'repeat') {
      out.push({
        key: `${mark.id}-arc`,
        markId: mark.id,
        color,
        lane: depth,
        fromX: cardCenterX(order.indexOf(mark.endId)),
        toX: cardCenterX(order.indexOf(mark.startId)),
        label: '↩ 跳回',
        title: `反复跳回：第 ${order.labelOf(mark.endId)} 小节 → 第 ${order.labelOf(mark.startId)} 小节`,
      })
    } else {
      out.push({
        key: `${mark.id}-arc-jump`,
        markId: mark.id,
        color,
        lane: depth,
        fromX: cardCenterX(order.indexOf(mark.firstEndId)),
        toX: cardCenterX(order.indexOf(mark.startId)),
        label: '↩ 第一房末跳回',
        title: `换结尾反复：第一房末第 ${order.labelOf(mark.firstEndId)} 小节 → 起点第 ${order.labelOf(mark.startId)} 小节`,
      })
    }
  }
  return out
})

function bracketPath(b: BracketSeg): string {
  const x1 = cardStepX(b.lo) + 3
  const x2 = cardStepX(b.hi) + CARD_W - 3
  const y = bracketLineY(b.lane)
  return `M ${x1} ${y + 9} V ${y} H ${x2} V ${y + 9}`
}

function bracketMidX(b: BracketSeg): number {
  return (cardStepX(b.lo) + cardStepX(b.hi) + CARD_W) / 2
}

function arcPath(a: ArcSeg): string {
  const yEnd = OVERLAY_H - 4
  const peak = arcPeakY(a.lane)
  return `M ${a.fromX} ${yEnd} C ${a.fromX} ${peak}, ${a.toX} ${peak}, ${a.toX} ${yEnd}`
}

function arcLabelPos(a: ArcSeg): { x: number; y: number } {
  const yEnd = OVERLAY_H - 4
  const peak = arcPeakY(a.lane)
  return { x: (a.fromX + a.toX) / 2, y: 0.25 * yEnd + 0.75 * peak - 7 }
}

function isSelected(id: string): boolean {
  return props.selectedMarkId === id
}
</script>

<template>
  <svg
    class="mark-overlay"
    :width="width"
    :height="OVERLAY_H"
    :viewBox="`0 0 ${width} ${OVERLAY_H}`"
    role="img"
    aria-label="反复记号管辖范围示意图"
  >
    <defs>
      <marker
        v-for="(m, i) in marks"
        :id="`arc-arrow-${i}`"
        :key="m.id"
        viewBox="0 0 10 10"
        refX="9"
        refY="5"
        markerWidth="7"
        markerHeight="7"
        orient="auto-start-reverse"
      >
        <path d="M 0 0 L 10 5 L 0 10 z" :fill="markColor(marks, m.id)" />
      </marker>
    </defs>

    <!-- 跳回弧线（先画，压在括号下层） -->
    <g
      v-for="a in arcs"
      :key="a.key"
      class="arc-group"
      :class="{ 'is-selected': isSelected(a.markId) }"
      @click="emit('select-mark', a.markId)"
    >
      <path
        :d="arcPath(a)"
        fill="none"
        :stroke="a.color"
        :stroke-width="isSelected(a.markId) ? 3 : 2"
        stroke-linecap="round"
        :marker-end="`url(#arc-arrow-${marks.findIndex((m) => m.id === a.markId)})`"
        opacity="0.85"
      />
      <text
        :x="arcLabelPos(a).x"
        :y="arcLabelPos(a).y"
        text-anchor="middle"
        class="arc-label"
        :fill="a.color"
      >
        {{ a.label }}
        <title>{{ a.title }}</title>
      </text>
      <title>{{ a.title }}（点击定位记号）</title>
    </g>

    <!-- 管辖括号 -->
    <g
      v-for="b in brackets"
      :key="b.key"
      class="bracket-group"
      :class="{ 'is-selected': isSelected(b.markId) }"
      @click="emit('select-mark', b.markId)"
    >
      <path
        :d="bracketPath(b)"
        fill="none"
        :stroke="b.color"
        :stroke-width="isSelected(b.markId) ? 3.4 : 2.2"
        stroke-linejoin="round"
        stroke-linecap="round"
      />
      <text
        :x="bracketMidX(b)"
        :y="bracketLineY(b.lane) - 7"
        text-anchor="middle"
        class="bracket-label"
        :fill="b.color"
      >
        {{ b.label }}
        <title>{{ b.title }}</title>
      </text>
      <title>{{ b.title }}（点击定位记号）</title>
    </g>
  </svg>
</template>

<style scoped>
.mark-overlay {
  display: block;
  flex: none;
  overflow: visible;
}
.bracket-group,
.arc-group {
  cursor: pointer;
}
.bracket-group path,
.arc-group path {
  transition: stroke-width 0.15s ease, opacity 0.15s ease;
}
.bracket-group:hover path,
.arc-group:hover path {
  stroke-width: 3.4;
  opacity: 1;
}
.bracket-label {
  font-size: 11.5px;
  font-weight: 700;
  font-family: inherit;
  paint-order: stroke;
  stroke: #fbf7ee;
  stroke-width: 3.5px;
  stroke-linejoin: round;
  pointer-events: none;
}
.arc-label {
  font-size: 11px;
  font-weight: 700;
  font-family: inherit;
  paint-order: stroke;
  stroke: #fbf7ee;
  stroke-width: 3.5px;
  stroke-linejoin: round;
  pointer-events: none;
}
.is-selected .bracket-label,
.is-selected .arc-label {
  font-weight: 800;
}
</style>

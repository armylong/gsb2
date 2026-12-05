<script setup lang="ts">
import { computed } from 'vue'
import type { LayerId, StageMetrics } from '../types'
import { formatPx } from '../lib/expr'

const props = defineProps<{
  stageId: string
  metrics: StageMetrics | null
  viewW: number
  viewH: number
  gutterTop: number
  gutterBottom: number
  selected: LayerId
}>()

const BLUE = '#2563eb'
const ORANGE = '#ea580c'
const INDIGO = '#4338ca'
const INK = '#334155'

interface LabelPos {
  key: string
  text: string
  x: number
  y: number
  cls: string
}

const m = computed(() => props.metrics)

const mappedRect = (box: { x: number; y: number; w: number; h: number }) => ({
  x: box.x,
  y: box.y + props.gutterTop,
  w: box.w,
  h: box.h,
})

const selRect = computed(() => {
  if (!m.value) return null
  const box = m.value.rects[props.selected]
  if (!box) return null
  return { ...mappedRect(box), rx: props.selected === 'page' ? 14 : props.selected === 'card' ? 12 : 10 }
})

const pageDim = computed(() => {
  if (!m.value) return null
  const p = mappedRect(m.value.rects.page)
  const y = props.gutterTop / 2 + 1
  return { x0: p.x, x1: p.x + p.w, y, topY: p.y, cx: p.x + p.w / 2 }
})

const padDims = computed(() => {
  if (!m.value) return null
  const inner = mappedRect(m.value.rects.inner)
  const text = mappedRect(m.value.rects.text)
  const bL = m.value.innerBorderLeft || 0
  const bR = m.value.innerBorderRight || 0
  const yLine = inner.y + 13

  const l0 = inner.x + bL
  const l1 = text.x
  const r0 = text.x + text.w
  const r1 = inner.x + inner.w - bR

  return {
    yLine,
    left: { x0: l0, x1: Math.max(l1, l0 + 1), cx: (l0 + l1) / 2 },
    right: { x0: Math.min(r0, r1 - 1), x1: r1, cx: (r0 + r1) / 2 },
    inner,
    equal: Math.abs(m.value.padLeftPx - m.value.padRightPx) <= 0.6,
    centerX: inner.x + inner.w / 2,
    innerBottomY: inner.y + inner.h,
  }
})

/** 字号标注：从内层底边引一条虚线到下方沟槽的标签 */
const fontCallout = computed(() => {
  if (!m.value || !padDims.value) return null
  const labelY = props.gutterTop + m.value.docHeight + props.gutterBottom / 2
  return {
    x: padDims.value.centerX,
    fromY: padDims.value.innerBottomY,
    toY: labelY - 11,
    labelY,
  }
})

const labels = computed<LabelPos[]>(() => {
  const out: LabelPos[] = []
  if (!m.value) return out
  if (pageDim.value) {
    out.push({
      key: 'page-width',
      text: `父框宽度 ${formatPx(m.value.rects.page.w)}px`,
      x: pageDim.value.cx,
      y: pageDim.value.y,
      cls: 'page',
    })
  }
  const d = padDims.value
  if (d) {
    const eq = d.equal ? ' ✓' : ''
    out.push({
      key: 'pad-left',
      text: `左留白 ${formatPx(m.value.padLeftPx)}px${eq}`,
      x: d.left.cx,
      y: d.yLine,
      cls: 'left',
    })
    out.push({
      key: 'pad-right',
      text: `右留白 ${formatPx(m.value.padRightPx)}px${eq}`,
      x: d.right.cx,
      y: d.yLine,
      cls: 'right',
    })
  }
  if (fontCallout.value) {
    out.push({
      key: 'font-size',
      text: `内层字号 ${formatPx(m.value.innerFontPx)}px`,
      x: fontCallout.value.x,
      y: fontCallout.value.labelY,
      cls: 'font',
    })
  }
  return out
})

const markerBlue = `${props.stageId}-arrow-blue`
const markerOrange = `${props.stageId}-arrow-orange`
const markerIndigo = `${props.stageId}-arrow-indigo`
</script>

<template>
  <div class="overlay-layer" aria-hidden="true">
    <svg :viewBox="`0 0 ${viewW} ${viewH}`" preserveAspectRatio="none">
      <defs>
        <marker :id="markerBlue" viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
          <path d="M0,0.5 L10,5 L0,9.5 z" :fill="BLUE" />
        </marker>
        <marker :id="markerOrange" viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
          <path d="M0,0.5 L10,5 L0,9.5 z" :fill="ORANGE" />
        </marker>
        <marker :id="markerIndigo" viewBox="0 0 10 10" refX="9.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0.5 L10,5 L0,9.5 z" :fill="INDIGO" />
        </marker>
      </defs>

      <!-- 选中层高亮框 -->
      <rect
        v-if="selRect"
        class="sel-rect"
        :x="selRect.x - 3"
        :y="selRect.y - 3"
        :width="selRect.w + 6"
        :height="selRect.h + 6"
        :rx="selRect.rx + 3"
      />

      <!-- 父框宽度尺寸线（顶部沟槽） -->
      <g v-if="pageDim">
        <line
          class="dim-extension"
          :x1="pageDim.x0"
          :y1="pageDim.y"
          :x2="pageDim.x0"
          :y2="pageDim.topY + 2"
          :stroke="INDIGO"
        />
        <line
          class="dim-extension"
          :x1="pageDim.x1"
          :y1="pageDim.y"
          :x2="pageDim.x1"
          :y2="pageDim.topY + 2"
          :stroke="INDIGO"
        />
        <line
          class="dim-line"
          :x1="pageDim.x0"
          :y1="pageDim.y"
          :x2="pageDim.x1"
          :y2="pageDim.y"
          :stroke="INDIGO"
          :marker-start="`url(#${markerIndigo})`"
          :marker-end="`url(#${markerIndigo})`"
        />
      </g>

      <!-- 左右留白尺寸线（画在内层顶部的留白带里） -->
      <g v-if="padDims">
        <line
          class="dim-line"
          :x1="padDims.left.x0"
          :y1="padDims.yLine"
          :x2="padDims.left.x1"
          :y2="padDims.yLine"
          :stroke="BLUE"
          :marker-start="`url(#${markerBlue})`"
          :marker-end="`url(#${markerBlue})`"
        />
        <line
          class="dim-line"
          :x1="padDims.right.x0"
          :y1="padDims.yLine"
          :x2="padDims.right.x1"
          :y2="padDims.yLine"
          :stroke="ORANGE"
          :marker-start="`url(#${markerOrange})`"
          :marker-end="`url(#${markerOrange})`"
        />
      </g>

      <!-- 内层字号引线到下方沟槽 -->
      <line
        v-if="fontCallout"
        :x1="fontCallout.x"
        :y1="fontCallout.fromY"
        :x2="fontCallout.x"
        :y2="fontCallout.toY"
        :stroke="INK"
        stroke-width="1.2"
        stroke-dasharray="4 4"
        opacity="0.6"
      />
    </svg>

    <!-- HTML 标签（与 SVG 同一自然像素坐标系，随 surface 一起缩放） -->
    <div
      v-for="label in labels"
      :key="label.key"
      class="dim-label"
      :class="label.cls"
      :style="{ left: `${label.x}px`, top: `${label.y}px` }"
    >
      {{ label.text }}
    </div>
  </div>
</template>

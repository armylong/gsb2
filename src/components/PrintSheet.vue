<script setup lang="ts">
import { computed, ref } from 'vue'
import { useLayout } from '../composables/useLayout'
import { useStudio } from '../store/studio'
import { itemLabel, paperLength } from '../core/geometry'
import type { RingItem } from '../types'

const layout = useLayout()
const studio = useStudio()
const { state, displayCircumference, paperBands } = layout

const showOverlap = ref(true)
const showMarks = ref(true)
const showGrid = ref(false)
const zoom = ref(1)
/** 打印缩放：1:1 原尺寸，或压到 A4 可印宽 */
const printScale = ref<'100' | 'a4-landscape' | 'a4-portrait'>('100')

const paperX = 26
const topPad = 32
const totalLength = computed(() => Math.max(...paperBands.value.map((b) => b.length)))
const totalHeight = computed(() => paperBands.value.reduce((sum, b) => sum + b.height, 0))

const baseW = computed(() => paperX + totalLength.value + 16)
const baseH = computed(() => topPad + totalHeight.value + 16)
const svgW = computed(() => baseW.value)
const svgH = computed(() => baseH.value)

const A4_LANDSCAPE_MM = 277
const A4_PORTRAIT_MM = 190

const printWidthMm = computed(() => {
  if (printScale.value === '100') return svgW.value
  const cap = printScale.value === 'a4-landscape' ? A4_LANDSCAPE_MM : A4_PORTRAIT_MM
  return svgW.value * Math.min(1, cap / svgW.value)
})

const printPercent = computed(() => Math.round((printWidthMm.value / svgW.value) * 100))

const oversizeWarning = computed(() =>
  printPercent.value < 100
    ? `按当前纸张会缩到 ${printPercent.value}%，1 mm 的记号不再是实际 1 mm，对贴前请确认比例。`
    : '',
)

const bands = computed(() =>
  paperBands.value.map((band) => ({
    ring: band.ring,
    y: topPad + (band.y - paperBands.value[0].y),
    height: band.height,
    length: band.length,
    circumference: displayCircumference.value,
  })),
)

const overlapBands = computed(() =>
  bands.value.map((band) => ({ id: band.ring.id, x: paperX, y: band.y, w: band.ring.overlap, h: band.height })),
)

const flapBands = computed(() =>
  bands.value.map((band) => ({
    id: band.ring.id,
    x: paperX + band.circumference,
    y: band.y,
    w: band.ring.overlap,
    h: band.height,
  })),
)

const registration = computed(() =>
  bands.value.map((band) => ({
    id: band.ring.id,
    frontX: paperX + band.circumference / 2,
    seamX: paperX + band.circumference,
    yTop: band.y,
    yBottom: band.y + band.height,
    height: band.height,
    circumference: band.circumference,
  })),
)

interface PrintItem {
  key: string
  ringId: string
  itemId: string
  kind: string
  color: string
  x: number
  y: number
  w: number
  h: number
  text?: string
  dir?: number
  overlap: number
}

const items = computed<PrintItem[]>(() => {
  const out: PrintItem[] = []
  for (const band of bands.value) {
    for (const item of band.ring.items as RingItem[]) {
      const total = paperLength(band.circumference, band.ring.overlap)
      const x0 = Math.max(0, item.s)
      const x1 = Math.min(total, item.s + item.w)
      if (x1 <= x0 + 0.001) continue
      out.push({
        key: `${band.ring.id}:${item.id}`,
        ringId: band.ring.id,
        itemId: item.id,
        kind: item.kind,
        color: item.color,
        x: paperX + x0,
        y: band.y + band.height - item.t - item.h,
        w: x1 - x0,
        h: item.h,
        text: item.text,
        dir: item.dir,
        overlap: studio.overlapMap.value[item.id] ?? 0,
      })
    }
  }
  return out
})

function arrowPoints(entry: PrintItem): string {
  const w = entry.w
  const h = entry.h
  const dir = entry.dir === -1 ? -1 : 1
  const cy = entry.y + h / 2
  const shaft = Math.max(0.06, h * 0.12)
  const pts: [number, number][] =
    dir === 1
      ? [
          [entry.x + 0.06 * w, cy - shaft],
          [entry.x + 0.68 * w, cy - shaft],
          [entry.x + 0.68 * w, cy - 0.34 * h],
          [entry.x + 0.96 * w, cy],
          [entry.x + 0.68 * w, cy + 0.34 * h],
          [entry.x + 0.68 * w, cy + shaft],
          [entry.x + 0.06 * w, cy + shaft],
        ]
      : [
          [entry.x + 0.94 * w, cy - shaft],
          [entry.x + 0.32 * w, cy - shaft],
          [entry.x + 0.32 * w, cy - 0.34 * h],
          [entry.x + 0.04 * w, cy],
          [entry.x + 0.32 * w, cy + 0.34 * h],
          [entry.x + 0.32 * w, cy + shaft],
          [entry.x + 0.94 * w, cy + shaft],
        ]
  return pts.map(([px, py]) => `${px.toFixed(2)},${py.toFixed(2)}`).join(' ')
}

const rulerTicks = computed(() => {
  const ticks: { x: number; value: number; major: boolean }[] = []
  const step = totalLength.value > 500 ? 20 : 10
  for (let v = 0; v <= totalLength.value + 0.1; v += step) {
    ticks.push({ x: paperX + v, value: Math.round(v), major: v % (step * 4) === 0 })
  }
  return ticks
})

function print(): void {
  window.print()
}

function selectItem(entry: PrintItem): void {
  studio.select(entry.ringId, entry.itemId, 'flat')
}

const hasEntry = computed(() => studio.enteredIds.value.size > 0)
</script>

<template>
  <section class="print-view">
    <header class="print-head">
      <div>
        <h2>可打印展开稿</h2>
        <p class="muted small">
          {{ state.sampleName }} · 纸长 {{ totalLength.toFixed(0) }} mm · 总高 {{ totalHeight.toFixed(0) }} mm ·
          打印输出 {{ printWidthMm.toFixed(0) }} mm 宽（{{ printPercent }}%）
        </p>
        <p v-if="oversizeWarning" class="warn-line">{{ oversizeWarning }}</p>
      </div>
      <div class="print-tools">
        <label class="toggle"><input v-model="showOverlap" type="checkbox" /> 搭接范围</label>
        <label class="toggle"><input v-model="showMarks" type="checkbox" /> 裁边与记号</label>
        <label class="toggle"><input v-model="showGrid" type="checkbox" /> 10 mm 网格</label>
        <label class="toggle">
          打印尺寸
          <select v-model="printScale">
            <option value="100">1:1（原尺寸）</option>
            <option value="a4-landscape">A4 横向</option>
            <option value="a4-portrait">A4 纵向</option>
          </select>
        </label>
        <button class="icon-btn" @click="zoom = Math.min(2, zoom + 0.1)">放大</button>
        <button class="icon-btn" @click="zoom = Math.max(0.5, zoom - 0.1)">缩小</button>
        <button class="icon-btn primary" @click="print">打印</button>
      </div>
    </header>

    <div class="print-scroll">
      <svg
        class="print-svg"
        :viewBox="`0 0 ${svgW} ${svgH}`"
        :style="{ width: `${printWidthMm * zoom}mm`, maxWidth: '100%' }"
      >
        <defs>
          <pattern id="p-under" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
            <rect width="3" height="3" fill="rgba(163,33,47,0.06)" />
            <line x1="0" y1="0" x2="0" y2="3" stroke="rgba(163,33,47,0.55)" stroke-width="0.5" />
          </pattern>
          <pattern id="p-flap" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(-35)">
            <rect width="4" height="4" fill="rgba(42,90,165,0.06)" />
            <line x1="0" y1="0" x2="0" y2="4" stroke="rgba(42,90,165,0.5)" stroke-width="0.5" />
          </pattern>
          <pattern id="p-grid" width="10" height="10" patternUnits="userSpaceOnUse">
            <path d="M 0 0 L 0 10 M 0 0 L 10 0" fill="none" stroke="rgba(90,80,60,0.16)" stroke-width="0.18" />
          </pattern>
        </defs>

        <rect
          v-if="showGrid"
          :x="paperX"
          :y="topPad"
          :width="totalLength"
          :height="totalHeight"
          fill="url(#p-grid)"
        />

        <!-- 纸面 -->
        <g v-for="band in bands" :key="`pb-${band.ring.id}`">
          <rect
            :x="paperX"
            :y="band.y"
            :width="band.length"
            :height="band.height"
            fill="#fdfbf4"
            stroke="#b7ac93"
            stroke-width="0.4"
          />
          <!-- 左侧标注栏 -->
          <text :x="2" :y="band.y + 5" font-size="3.2" fill="#3f4a57" font-weight="700">
            {{ band.ring.name }}
          </text>
          <text :x="2" :y="band.y + 9.4" font-size="2.5" fill="#7d735e">
            高 {{ band.height }}
          </text>
          <text :x="2" :y="band.y + 12.6" font-size="2.5" fill="#7d735e">
            长 {{ band.length }}
          </text>
          <text :x="2" :y="band.y + 15.8" font-size="2.5" fill="#7d735e">
            搭接 {{ band.ring.overlap }}
          </text>
        </g>

        <!-- 搭接范围 -->
        <g v-if="showOverlap">
          <rect
            v-for="zone in overlapBands"
            :key="`ob-${zone.id}`"
            :x="zone.x"
            :y="zone.y"
            :width="zone.w"
            :height="zone.h"
            fill="url(#p-under)"
          />
          <rect
            v-for="zone in flapBands"
            :key="`fb-${zone.id}`"
            :x="zone.x"
            :y="zone.y"
            :width="zone.w"
            :height="zone.h"
            fill="url(#p-flap)"
          />
          <text
            v-for="zone in overlapBands"
            :key="`ot-${zone.id}`"
            :x="zone.x + 1.4"
            :y="zone.y + zone.h - 2.4"
            font-size="2.5"
            fill="#8b2f3b"
          >
            ← 被压区
          </text>
          <text
            v-for="zone in flapBands"
            :key="`ft-${zone.id}`"
            :x="zone.x + 1.4"
            :y="zone.y + zone.h - 2.4"
            font-size="2.5"
            fill="#2a5aa5"
          >
            搭接层 →
          </text>
        </g>

        <!-- 图案 -->
        <g v-for="entry in items" :key="`pi-${entry.key}`" class="print-item" @click="selectItem(entry)">
          <g>
            <text
              v-if="entry.kind === 'text'"
              :x="entry.x + entry.w / 2"
              :y="entry.y + entry.h / 2"
              :font-size="Math.max(2.4, entry.h * 0.76)"
              :fill="entry.color"
              text-anchor="middle"
              dominant-baseline="central"
              font-weight="700"
              :textLength="Math.max(3, entry.w - 3)"
              lengthAdjust="spacingAndGlyphs"
            >
              {{ entry.text }}
            </text>
            <polygon
              v-else-if="entry.kind === 'arrow'"
              :points="arrowPoints(entry)"
              :fill="entry.color"
            />
            <rect
              v-else
              :x="entry.x"
              :y="entry.y"
              :width="entry.w"
              :height="entry.h"
              :fill="entry.color"
              rx="0.8"
            />
          </g>
          <rect
            v-if="entry.overlap > 0.1"
            :x="entry.x - 0.7"
            :y="entry.y - 0.7"
            :width="entry.w + 1.4"
            :height="entry.h + 1.4"
            fill="none"
            stroke="rgba(163,33,47,0.75)"
            stroke-width="0.3"
            stroke-dasharray="1 1.2"
          />
        </g>

        <!-- 裁边与记号 -->
        <g v-if="showMarks">
          <g v-for="reg in registration" :key="`rg-${reg.id}`">
            <!-- 裁边（纸头与纸尾） -->
            <line
              :x1="paperX"
              :y1="reg.yTop - 2.4"
              :x2="paperX"
              :y2="reg.yBottom + 2.4"
              stroke="#a3212f"
              stroke-width="0.7"
              stroke-dasharray="2.2 1.2"
            />
            <line
              :x1="paperX + reg.circumference"
              :y1="reg.yTop"
              :x2="paperX + reg.circumference"
              :y2="reg.yBottom"
              stroke="#2a5aa5"
              stroke-width="0.5"
              stroke-dasharray="1.2 1.4"
            />
            <!-- 纸头打头记号 -->
            <polygon
              :points="`${paperX - 3.4},${reg.yTop + 1.2} ${paperX - 3.4},${reg.yTop + 5.6} ${paperX - 0.6},${reg.yTop + 3.4}`"
              fill="#17202b"
            />
            <text
              :x="paperX - 4.4"
              :y="reg.yTop - 2"
              font-size="2.3"
              text-anchor="end"
              fill="#17202b"
            >
              纸头·对齐起点
            </text>

            <!-- 正面标记 -->
            <line
              :x1="reg.frontX"
              :y1="reg.yTop - 2.2"
              :x2="reg.frontX"
              :y2="reg.yBottom + 2.2"
              stroke="#0e6e63"
              stroke-width="0.5"
              stroke-dasharray="1 1.5"
            />
            <polygon
              :points="`${reg.frontX - 2},${reg.yTop - 2.6} ${reg.frontX + 2},${reg.yTop - 2.6} ${reg.frontX},${reg.yTop + 0.2}`"
              fill="#0e6e63"
            />

            <!-- 纸尾与搭接线 -->
            <text
              :x="paperX + reg.circumference + 2"
              :y="reg.yTop + 4"
              font-size="2.2"
              fill="#2a5aa5"
            >
              搭接线
            </text>
            <text
              :x="paperX + reg.circumference / 2"
              :y="reg.yBottom + 8.4"
              font-size="2.3"
              text-anchor="middle"
              fill="#0e6e63"
            >
              正面 {{ reg.circumference / 2 }} mm
            </text>
          </g>

          <!-- 四角裁切角标 -->
          <g v-for="band in bands" :key="`cb-${band.ring.id}`">
            <path
              :d="`M ${paperX - 2.4} ${band.y} L ${paperX} ${band.y} M ${paperX} ${band.y} L ${paperX} ${band.y + 2.4}`"
              stroke="#a3212f"
              stroke-width="0.5"
            />
            <path
              :d="`M ${paperX + band.length} ${band.y} L ${paperX + band.length + 2.4} ${band.y} M ${paperX + band.length} ${band.y} L ${paperX + band.length} ${band.y + 2.4}`"
              stroke="#a3212f"
              stroke-width="0.5"
            />
            <path
              :d="`M ${paperX - 2.4} ${band.y + band.height} L ${paperX} ${band.y + band.height} M ${paperX} ${band.y + band.height - 2.4} L ${paperX} ${band.y + band.height}`"
              stroke="#a3212f"
              stroke-width="0.5"
            />
            <path
              :d="`M ${paperX + band.length} ${band.y + band.height} L ${paperX + band.length + 2.4} ${band.y + band.height} M ${paperX + band.length} ${band.y + band.height - 2.4} L ${paperX + band.length} ${band.y + band.height}`"
              stroke="#a3212f"
              stroke-width="0.5"
            />
          </g>

          <!-- 顶部毫米尺 -->
          <g>
            <line
              :x1="paperX"
              :y1="topPad - 12"
              :x2="paperX + totalLength"
              :y2="topPad - 12"
              stroke="#8b816b"
              stroke-width="0.3"
            />
            <g v-for="tick in rulerTicks" :key="`rt-${tick.value}`">
              <line
                :x1="tick.x"
                :y1="topPad - 12"
                :x2="tick.x"
                :y2="topPad - (tick.major ? 9.4 : 10.8)"
                stroke="#8b816b"
                stroke-width="0.28"
              />
              <text
                v-if="tick.major"
                :x="tick.x"
                :y="topPad - 13.2"
                font-size="2.4"
                text-anchor="middle"
                fill="#8b816b"
              >
                {{ tick.value }}
              </text>
            </g>
          </g>
        </g>

        <text :x="paperX" :y="svgH - 3" font-size="2.6" fill="#7d735e">
          红线=裁边 · 绿线=正面标记 · 黑三角=纸头对齐起点 · 蓝虚线=搭接线 · 红色斜线=被压区 · 蓝色斜线=搭接层 · 红框图案=有部分落在搭接区
        </text>
      </svg>
    </div>

    <footer class="print-foot">
      <div class="legend">
        <span class="key"><span class="mark cut" /> 裁边</span>
        <span class="key"><span class="mark seam" /> 搭接线</span>
        <span class="key"><span class="mark front" /> 正面标记</span>
        <span class="key"><span class="mark head" /> 纸头对齐</span>
        <span class="key"><span class="mark under" /> 被压区</span>
        <span class="key"><span class="mark flap" /> 搭接层</span>
      </div>
      <p v-if="hasEntry" class="muted tiny">带红框的图案目前有部分落在搭接区，打印后可对照筒面确认。</p>
    </footer>
  </section>
</template>

<style scoped>
.print-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: #f7f3e9;
}

.print-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px 4px;
  flex-wrap: wrap;
}

.print-head h2 {
  margin: 0;
  font-size: 15px;
}

.small {
  font-size: 11.5px;
  margin: 3px 0 0;
}

.warn-line {
  font-size: 11px;
  margin: 3px 0 0;
  color: #8a4d06;
}

.print-tools {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--ink-soft);
}

.icon-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fffdf7;
}

.print-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 8px 16px;
  display: flex;
  justify-content: center;
}

.print-svg {
  background: #fffdf7;
  border: 1px solid #ddd3bd;
  border-radius: 6px;
  box-shadow: 0 4px 18px rgba(46, 38, 24, 0.08);
  height: auto;
}

.print-item {
  cursor: pointer;
}

.print-foot {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 8px 16px 12px;
  border-top: 1px dashed #ddd3bd;
}

.legend {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 10.5px;
  color: var(--ink-soft);
}

.key {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.mark {
  width: 14px;
  height: 8px;
  border-radius: 2px;
  display: inline-block;
}

.mark.cut {
  border: 1px dashed #a3212f;
}

.mark.seam {
  border: 1px dashed #2a5aa5;
}

.mark.front {
  background: #0e6e63;
}

.mark.head {
  background: #17202b;
}

.mark.under {
  background: repeating-linear-gradient(35deg, #f3dadf 0 2px, #d9a9b2 2px 3px);
}

.mark.flap {
  background: repeating-linear-gradient(-35deg, #dbe6f6 0 2px, #9eb6dd 2px 3px);
}

.tiny {
  font-size: 10.5px;
  margin: 0;
}
</style>

<style>
@media print {
  body {
    background: #fff !important;
  }
  .print-view .print-head,
  .print-view .print-foot {
    display: none !important;
  }
  .print-view .print-scroll {
    overflow: visible !important;
    padding: 0 !important;
  }
  .print-view .print-svg {
    border: 0 !important;
    box-shadow: none !important;
    width: 100% !important;
    max-width: none !important;
  }
  @page {
    margin: 12mm;
  }
}
</style>

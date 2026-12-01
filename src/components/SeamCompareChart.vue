<script setup lang="ts">
import { computed } from 'vue'
import { EDGE_MAP, PIECE_MAP, POINT_DEF_MAP } from '../pattern/catalog'
import type { PairReport, StationReport } from '../pattern/check'

const props = defineProps<{ report: PairReport }>()
const emit = defineEmits<{ (e: 'locate', key: string): void }>()

const W = 400
const H = 262
const X0 = 122
const PLOT_W = 246
const YA = 102
const YB = 208

const pair = computed(() => props.report.pairing)

const scale = computed(() => {
  const maxLen = Math.max(props.report.lenA, props.report.lenB, 1) * 1.14
  return PLOT_W / maxLen
})

const xA = (d: number) => X0 + d * scale.value
const xB = (d: number) => X0 + d * scale.value

const endLabel = (edgeId: string, end: 'start' | 'end'): string => {
  const edge = EDGE_MAP[edgeId]
  const pid = end === 'start' ? edge.anchors[0] : edge.anchors[edge.anchors.length - 1]
  return POINT_DEF_MAP[pid]?.def.label ?? pid
}

/** 轨标题用的短边名：去掉括号说明与末尾「弧」 */
function shortEdge(edgeId: string): string {
  return EDGE_MAP[edgeId].label.replace(/\(.*?\)/g, '').replace(/弧$/, '')
}

/** B 轨按配对映射方向绘制：反向时左端对应 B 定义方向的终点 */
const bLeftLabel = computed(() =>
  pair.value.reverse ? endLabel(pair.value.b, 'end') : endLabel(pair.value.b, 'start'),
)
const bRightLabel = computed(() =>
  pair.value.reverse ? endLabel(pair.value.b, 'start') : endLabel(pair.value.b, 'end'),
)
const aLeftLabel = computed(() => endLabel(pair.value.a, 'start'))
const aRightLabel = computed(() => endLabel(pair.value.a, 'end'))

const pieceLabel = (edgeId: string): string => PIECE_MAP[EDGE_MAP[edgeId].piece].label

const colorOf = (s: StationReport): string =>
  s.status === 'mismatch' ? '#dc2626' : s.status === 'missing' ? '#94a3b8' : '#15803d'

const markerPath = (x: number, y: number, r = 5): string =>
  `M ${x} ${y - r} L ${x + r} ${y} L ${x} ${y + r} L ${x - r} ${y} Z`

const reserveAnnot = computed(() => {
  if (props.report.reserveExtra == null) return null
  const xMaxEnd = X0 + Math.max(props.report.lenA, props.report.lenB) * scale.value
  return { x: Math.min(xMaxEnd + 8, W - 78), text: `长余 +${props.report.reserveExtra.toFixed(2)}cm` }
})
</script>

<template>
  <svg :viewBox="`0 0 ${W} ${H}`" class="compare-chart" role="img" aria-label="配对缝边缺口对照图">
    <!-- 方向说明 -->
    <text x="0" y="18" font-size="11" font-weight="800" :fill="pair.reverse ? '#9333ea' : '#2563eb'">
      {{ pair.reverse ? '⇄ 反向对照：B 边缺口距离已从配对共同端翻转' : '→ 同向对照：两边都从同一端量距' }}
    </text>

    <!-- A 轨 -->
    <text :x="X0 - 10" :y="YA - 14" text-anchor="end" font-size="11" font-weight="800" fill="#22303c">
      {{ pieceLabel(pair.a) }} · {{ shortEdge(pair.a) }}（A）
    </text>
    <line
      :x1="X0"
      :y1="YA"
      :x2="xA(report.lenA)"
      :y2="YA"
      stroke="#475569"
      stroke-width="6"
      stroke-linecap="round"
    />
    <line :x1="X0" :y1="YA - 9" :x2="X0" :y2="YA + 9" stroke="#22303c" stroke-width="2" />
    <line
      :x1="xA(report.lenA)"
      :y1="YA - 9"
      :x2="xA(report.lenA)"
      :y2="YA + 9"
      stroke="#22303c"
      stroke-width="2"
    />
    <text :x="X0" :y="YA + 24" font-size="9.5" fill="#8a97a5" text-anchor="start">{{ aLeftLabel }}</text>
    <text :x="xA(report.lenA)" :y="YA + 24" font-size="9.5" fill="#8a97a5" text-anchor="end">{{ aRightLabel }}</text>

    <!-- B 轨 -->
    <text :x="X0 - 10" :y="YB - 14" text-anchor="end" font-size="11" font-weight="800" fill="#22303c">
      {{ pieceLabel(pair.b) }} · {{ shortEdge(pair.b) }}（B）
      <tspan v-if="pair.reverse" fill="#9333ea" font-size="10"> 反向</tspan>
    </text>
    <line
      :x1="X0"
      :y1="YB"
      :x2="xB(report.lenB)"
      :y2="YB"
      stroke="#475569"
      stroke-width="6"
      stroke-linecap="round"
    />
    <line :x1="X0" :y1="YB - 9" :x2="X0" :y2="YB + 9" stroke="#22303c" stroke-width="2" />
    <line
      :x1="xB(report.lenB)"
      :y1="YB - 9"
      :x2="xB(report.lenB)"
      :y2="YB + 9"
      stroke="#22303c"
      stroke-width="2"
    />
    <text :x="X0" :y="YB - 16" font-size="9.5" fill="#8a97a5" text-anchor="start">{{ bLeftLabel }}</text>
    <text :x="xB(report.lenB)" :y="YB - 16" font-size="9.5" fill="#8a97a5" text-anchor="end">{{ bRightLabel }}</text>

    <!-- 预留长度标注 -->
    <text v-if="reserveAnnot" :x="reserveAnnot.x" :y="(YA + YB) / 2 + 4" font-size="10" font-weight="800" fill="#b45309">
      {{ reserveAnnot.text }}
    </text>

    <!-- 缺口站位与连线 -->
    <g v-for="(s, si) in report.stations" :key="s.key">
      <line
        v-if="s.dA != null && s.dB != null && s.status === 'mismatch'"
        :x1="xA(s.dA)"
        :y1="YA + 7"
        :x2="xB(s.dB)"
        :y2="YB - 7"
        stroke="#dc2626"
        stroke-width="1.6"
        stroke-dasharray="4 3"
      />
      <text
        v-if="s.status === 'mismatch'"
        :x="(xA(s.dA!) + xB(s.dB!)) / 2"
        :y="(YA + YB) / 2 - 4"
        font-size="10"
        font-weight="800"
        fill="#dc2626"
        stroke="#fdfcf8"
        stroke-width="3.5"
        paint-order="stroke"
        text-anchor="middle"
      >第一处 Δ{{ Math.abs(s.delta ?? 0).toFixed(2) }}</text>

      <!-- A 缺口 -->
      <path
        v-if="s.dA != null"
        :d="markerPath(xA(s.dA), YA)"
        :fill="colorOf(s)"
        stroke="#fdfcf8"
        stroke-width="1.4"
        class="chart-station"
        @click="emit('locate', s.key)"
      />
      <circle v-if="s.dA != null && report.firstMismatchKey === s.key" :cx="xA(s.dA)" :cy="YA" r="9" fill="none" stroke="#dc2626" stroke-width="2" class="focus-ring" />
      <text
        v-if="s.dA != null"
        :x="xA(s.dA)"
        :y="YA - 16 - (si % 2 === 1 ? 13 : 0)"
        font-size="9.5"
        font-weight="700"
        :fill="colorOf(s)"
        stroke="#fdfcf8"
        stroke-width="3"
        paint-order="stroke"
        text-anchor="middle"
        class="chart-station"
        @click="emit('locate', s.key)"
      >{{ s.label }} {{ s.dA.toFixed(1) }}</text>
      <circle :cx="xA(s.dA ?? 0)" :cy="YA" r="13" fill="transparent" class="chart-hit" @click="emit('locate', s.key)" />

      <!-- B 缺口 -->
      <path
        v-if="s.dB != null"
        :d="markerPath(xB(s.dB), YB)"
        :fill="colorOf(s)"
        stroke="#fdfcf8"
        stroke-width="1.4"
        class="chart-station"
        @click="emit('locate', s.key)"
      />
      <circle v-if="s.dB != null && report.firstMismatchKey === s.key" :cx="xB(s.dB)" :cy="YB" r="9" fill="none" stroke="#dc2626" stroke-width="2" class="focus-ring" />
      <text
        v-if="s.dB != null"
        :x="xB(s.dB)"
        :y="YB + 24 + (si % 2 === 1 ? 13 : 0)"
        font-size="9.5"
        font-weight="700"
        :fill="colorOf(s)"
        stroke="#fdfcf8"
        stroke-width="3"
        paint-order="stroke"
        text-anchor="middle"
        class="chart-station"
        @click="emit('locate', s.key)"
      >{{ s.label }} {{ s.dB.toFixed(1) }}</text>
      <circle :cx="xB(s.dB ?? 0)" :cy="YB" r="13" fill="transparent" class="chart-hit" @click="emit('locate', s.key)" />
    </g>

    <!-- 图例 -->
    <g :transform="`translate(${X0}, 250)`">
      <path :d="markerPath(0, 0, 4.5)" fill="#15803d" />
      <text x="10" y="3.5" font-size="10" fill="#5b6b7a">缺口对齐</text>
      <path :d="markerPath(86, 0, 4.5)" fill="#dc2626" />
      <text x="96" y="3.5" font-size="10" fill="#5b6b7a">错位（点缺口可在纸样上定位）</text>
    </g>
  </svg>
</template>

<style scoped>
.compare-chart {
  width: 100%;
  height: auto;
  display: block;
  background: #fbf8f0;
  border: 1px solid var(--line);
  border-radius: 10px;
  margin-bottom: 12px;
}
.chart-station {
  cursor: pointer;
}
.chart-hit {
  cursor: pointer;
}
</style>

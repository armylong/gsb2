<script setup lang="ts">
import { computed } from 'vue'
import { LocalWindow, positionIn } from '../lib/axis'
import {
  FormatDef,
  StoredCode,
  codeLabel,
  sameCode,
} from '../lib/format'
import { Ratio, formatRatio, ratioToNumber, cmp, sub, abs } from '../lib/rational'

const props = defineProps<{
  fmt: FormatDef
  win: LocalWindow
  value: Ratio
  lo: StoredCode
  hi: StoredCode
  exact: StoredCode | null
  chosen: StoredCode | null
  overflow: boolean
  nearZero: boolean
  gapLo: Ratio | null
  gapHi: Ratio | null
  crosses: boolean
}>()

const W = 1000
const H = 190
const PAD_L = 56
const PAD_R = 56
const AXIS_Y = 108

function px(v: Ratio): number {
  const t = positionIn(v, props.win)
  return PAD_L + t * (W - PAD_L - PAD_R)
}

const valueX = computed(() => px(props.value))
const loX = computed(() => px(props.lo.value))
const hiX = computed(() => px(props.hi.value))

const dots = computed(() =>
  props.win.codes.map((c) => ({
    x: px(c.value),
    code: c,
    isLo: sameCode(c, props.lo),
    isHi: sameCode(c, props.hi),
    isZero: c.kind === 'zero',
    isChosen: props.chosen ? sameCode(c, props.chosen) : false,
    label: codeLabel(c),
  })),
)

const loLabel = computed(() => codeLabel(props.lo))
const hiLabel = computed(() => codeLabel(props.hi))
const valueLabel = computed(() => formatRatio(props.value))

// 标签避让：针挨得太近时，左标签右对齐、右标签左对齐，字不再叠在一起
const crowded = computed(() => Math.abs(hiX.value - loX.value) < Math.max(96, loLabel.value.length * 8))
const loAnchor = computed(() => (crowded.value ? 'end' : 'middle'))
const hiAnchor = computed(() => (crowded.value ? 'start' : 'middle'))
const loLabelX = computed(() => (crowded.value ? loX.value - 6 : loX.value))
const hiLabelX = computed(() => (crowded.value ? hiX.value + 6 : hiX.value))
// 输入针离左邻值太近时，把它的标签往右挪一点，别压到邻值标签
const valueShift = computed(() => {
  const minGap = Math.max(54, valueLabel.value.length * 7)
  if (valueX.value - loX.value < minGap) return minGap - (valueX.value - loX.value)
  if (hiX.value - valueX.value < minGap) return -(minGap - (hiX.value - valueX.value))
  return 0
})
const valueLabelX = computed(() => Math.max(PAD_L - 10, Math.min(W - PAD_R + 10, valueX.value + valueShift.value)))

/** 两侧的格距文本，跨指数分界时强调 */
const gapText = computed(() => {
  if (props.overflow) return '输入已经越过右端：最近的格点是同号最大值'
  if (props.exact) return `这个值正好落在格点上；这一带格距是 ${props.gapLo ? formatRatio(props.gapLo) : props.gapHi ? formatRatio(props.gapHi) : '—'}`
  if (!props.gapLo && !props.gapHi) return ''
  if (!props.gapLo || !props.gapHi) {
    return `贴着数轴端点，${props.gapLo ? `左侧格距 ${formatRatio(props.gapLo)}` : `右侧格距 ${formatRatio(props.gapHi!)}`}`
  }
  if (props.crosses) return `左侧格距 ${formatRatio(props.gapLo)}，右侧格距 ${formatRatio(props.gapHi)}：这一步跨过了指数分界`
  return `两边格距都是 ${formatRatio(props.gapLo)}`
})

const zeroGap = computed(() => (props.nearZero ? '贴零：最近的一侧就是零' : ''))

const bandLeft = computed(() => Math.min(loX.value, hiX.value))
const bandWidth = computed(() => Math.abs(hiX.value - loX.value))
</script>

<template>
  <div class="line-wrap">
    <svg :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="`数轴：${valueLabel} 夹在 ${loLabel} 与 ${hiLabel} 之间`">
      <!-- 夹住输入的那一段，用淡色带标出来 -->
      <rect
        :x="bandLeft"
        :y="AXIS_Y - 13"
        :width="bandWidth"
        height="26"
        rx="4"
        class="segment"
      />
      <!-- 轴线 -->
      <line :x1="PAD_L - 28" :x2="W - PAD_R + 28" :y1="AXIS_Y" :y2="AXIS_Y" class="axis" />

      <!-- 每个可存储值一个圆点；相邻点的距离就是格距 -->
      <g v-for="(d, i) in dots" :key="i">
        <circle :cx="d.x" :cy="AXIS_Y" r="4" class="dot" :class="{ zero: d.isZero }" />
        <!-- 零单独标注 -->
        <text v-if="d.isZero" :x="d.x" :y="AXIS_Y + 30" text-anchor="middle" class="tick-label zero-label">0</text>
        <!-- 相邻两侧的刻度标值 -->
        <circle
          v-if="d.isLo"
          :cx="d.x"
          :cy="AXIS_Y"
          r="8"
          class="halo lo"
        />
        <circle
          v-if="d.isHi"
          :cx="d.x"
          :cy="AXIS_Y"
          r="8"
          class="halo hi"
        />
        <!-- 选中的存储值：外圈空心环 -->
        <circle
          v-if="d.isChosen"
          :cx="d.x"
          :cy="AXIS_Y"
          r="11.5"
          class="chosen-ring"
        />
      </g>

      <!-- 恰好落在格点上：只标一个值，别让两个同样的数叠在一起 -->
      <template v-if="exact">
        <line :x1="valueX" :x2="valueX" :y1="AXIS_Y + 14" :y2="AXIS_Y + 34" class="leader" />
        <text :x="valueX" :y="AXIS_Y + 52" text-anchor="middle" class="val-label exact-label-value">
          {{ loLabel }}
        </text>
        <text :x="valueX" :y="AXIS_Y + 68" text-anchor="middle" class="role-label">左右邻值都是它</text>
      </template>

      <template v-else>
        <!-- 左邻值标签（下方） -->
        <line :x1="loX" :x2="loX" :y1="AXIS_Y + 14" :y2="AXIS_Y + 34" class="leader" />
        <text :x="loLabelX" :y="AXIS_Y + 52" :text-anchor="loAnchor" class="val-label lo-label">
          {{ loLabel }}
        </text>
        <text :x="loLabelX" :y="AXIS_Y + 68" :text-anchor="loAnchor" class="role-label">左侧邻值</text>

        <!-- 右邻值标签（下方） -->
        <line :x1="hiX" :x2="hiX" :y1="AXIS_Y + 14" :y2="AXIS_Y + 34" class="leader" />
        <text :x="hiLabelX" :y="AXIS_Y + 52" :text-anchor="hiAnchor" class="val-label hi-label">
          {{ hiLabel }}
        </text>
        <text :x="hiLabelX" :y="AXIS_Y + 68" :text-anchor="hiAnchor" class="role-label">右侧邻值</text>
      </template>

      <!-- 输入本身：一根针，不做任何取整 -->
      <line :x1="valueX" :x2="valueX" :y1="AXIS_Y - 58" :y2="AXIS_Y - 12" class="needle" />
      <circle :cx="valueX" :cy="AXIS_Y - 58" r="4.5" class="needle-cap" />
        <!-- 针到标签的细引线，标签挪开时也认得出是谁 -->
      <line v-if="Math.abs(valueLabelX - valueX) > 4" :x1="valueX" :x2="valueLabelX" :y1="AXIS_Y - 58" :y2="AXIS_Y - 60" class="leader" />
      <text :x="valueLabelX" :y="AXIS_Y - 70" text-anchor="middle" class="value-label">
        {{ valueLabel }}
      </text>
      <text :x="valueLabelX" :y="AXIS_Y - 84" text-anchor="middle" class="role-label">你输入的原始数</text>

      <!-- 恰好落在格点上：针头旁的小字 -->
      <text
        v-if="exact"
        :x="valueX + 10"
        :y="AXIS_Y - 50"
        text-anchor="start"
        class="exact-label"
      >正好对上</text>

      <!-- 溢出：输入在窗口右侧外面 -->
      <text v-if="overflow" :x="hiX - 14" :y="AXIS_Y - 30" text-anchor="end" class="overflow-label">
        超出最大可存值 →
      </text>
    </svg>
    <div class="line-caption">
      <span v-if="gapText">{{ gapText }}</span>
      <span v-if="zeroGap">{{ zeroGap }}</span>
    </div>
  </div>
</template>

<style scoped>
.line-wrap {
  width: 100%;
}

svg {
  display: block;
  width: 100%;
  height: auto;
}

.axis {
  stroke: var(--baseline);
  stroke-width: 1.5;
}

.segment {
  fill: var(--accent-wash);
}

.dot {
  fill: var(--baseline);
}

.dot.zero {
  fill: var(--ink-2);
}

.halo.lo {
  fill: none;
  stroke: var(--series-1);
  stroke-width: 2;
}

.halo.hi {
  fill: none;
  stroke: var(--series-2);
  stroke-width: 2;
}

.chosen-ring {
  fill: none;
  stroke: var(--ink);
  stroke-width: 2;
}

.leader {
  stroke: var(--baseline);
  stroke-width: 1;
}

.needle {
  stroke: var(--ink);
  stroke-width: 2;
}

.needle-cap {
  fill: var(--ink);
}

.tick-label {
  font-family: var(--mono);
  font-size: 12px;
  fill: var(--muted);
}

.zero-label {
  fill: var(--ink-2);
  font-weight: 600;
}

.val-label {
  font-family: var(--mono);
  font-size: 14px;
  fill: var(--ink);
  font-variant-numeric: tabular-nums;
}

.lo-label {
  fill: var(--series-1);
}

.hi-label {
  fill: var(--series-2);
}

.role-label {
  font-size: 11px;
  fill: var(--muted);
}

.value-label {
  font-family: var(--mono);
  font-size: 14px;
  fill: var(--ink);
  font-weight: 600;
}

.exact-label {
  font-size: 12px;
  fill: var(--good);
}

.exact-label-value {
  fill: var(--good);
}

.overflow-label {
  font-size: 12px;
  fill: var(--critical);
}

.line-caption {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: var(--muted);
  padding: 4px 6px 0;
}

.line-caption span:first-child {
  color: var(--ink-2);
}
</style>

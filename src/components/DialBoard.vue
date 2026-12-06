<script setup lang="ts">
/**
 * 日晷底板 SVG。
 * 内部一律使用物理毫米：viewBox 单位 = mm，
 * 屏幕显示由外层 CSS 宽度（px 缩放）控制，打印时按 mm 原样出图。
 * 板坐标 x 东 y 北；SVG y 轴向下，故 sy = MARGIN + half - y。
 */
import { computed } from 'vue';
import type { HourLine, ShadowTrackPoint } from '../lib/geometry';
import type { ShadowResult } from '../lib/geometry';

const MARGIN = 30; // mm，板外留给方位标注与核尺

const props = defineProps<{
  boardSize: number;
  boardRotation: number;
  gnomonKind: 'polar' | 'vertical';
  lat: number;
  hourLines: HourLine[];
  legacyHourLines: HourLine[];
  showLegacy: boolean;
  single: ShadowResult | null;
  track: ShadowTrackPoint[];
  viewMode: 'single' | 'track';
  polarNight: boolean;
}>();

const half = computed(() => props.boardSize / 2);
const vbW = computed(() => props.boardSize + MARGIN * 2);
const vbH = computed(() => props.boardSize + MARGIN * 2 + 8);

function sx(x: number): number {
  return MARGIN + half.value + x;
}
function sy(y: number): number {
  return MARGIN + half.value - y;
}
function pt(p: { x: number; y: number }): string {
  return `${sx(p.x).toFixed(2)},${sy(p.y).toFixed(2)}`;
}

/** 需要避开方位字母的子午/东西向刻线（正午 12、6、18 点不画数字标签） */
const NO_LABEL_HOURS = new Set([6, 12, 18]);

/**
 * 出界标注锚点：放在板内、沿出界反方向留出避让，
 * 并刻意避开 N/S 子午线顶端的方位字母与真北箭头。
 */
/**
 * 出界标注锚点：按出界方位放在板内对应象限的安全位置，
 * 与方位字母、指北箭头、真北参照错开。
 */
function exitLabelAnchor(point: { x: number; y: number }) {
  const h = half.value;
  const q = 0.42;
  // 以影尖方向定象限，但把文字压在板内 42% 半径处
  const x = Math.sign(point.x || 1) * h * q;
  const y = Math.sign(point.y || 1) * h * 0.46;
  return { x, y };
}

/** 板内连续轨迹段（出界即断开） */
const trackSegments = computed(() => {
  const segs: ShadowTrackPoint[][] = [];
  let cur: ShadowTrackPoint[] = [];
  for (const p of props.track) {
    if (p.status === 'on-board' && p.point) {
      cur.push(p);
    } else {
      if (cur.length > 1) segs.push(cur);
      cur = [];
    }
  }
  if (cur.length > 1) segs.push(cur);
  return segs;
});

const onBoardPoints = computed(() =>
  props.track.filter((p) => p.status === 'on-board' && p.point),
);
const exitPoints = computed(() =>
  props.track.filter((p) => p.status === 'off-board' && p.exit),
);

// 方位字母放在四边中点偏内，并向东侧错位，避开子午/东西刻线主轴与正午影尖
const compassMarks = computed(() => {
  const d = half.value - 14;
  const off = half.value * 0.16;
  return [
    { label: 'N', x: off, y: d },
    { label: 'E', x: d, y: -off },
    { label: 'S', x: off * 1.4, y: -d },
    { label: 'W', x: -d, y: off },
  ];
});

// 核尺：板下方 100mm 分段尺
const rulerY = computed(() => half.value + 17);
const rulerTicks = computed(() => {
  const total = 100;
  const ticks = [];
  for (let i = 0; i <= total; i += 10) {
    ticks.push({ mm: i, major: i % 50 === 0 });
  }
  return { total, ticks };
});
</script>

<template>
  <svg
    class="dial-svg"
    :viewBox="`0 0 ${vbW} ${vbH}`"
    xmlns="http://www.w3.org/2000/svg"
    role="img"
    aria-label="日晷底板校样"
  >
    <!-- 板面 -->
    <rect
      :x="MARGIN"
      :y="MARGIN"
      :width="boardSize"
      :height="boardSize"
      rx="3"
      fill="#fff"
      stroke="var(--baseline)"
      stroke-width="0.4"
    />

    <!-- 板上方位标记（与板固连，随板旋转） -->
    <g :transform="`rotate(${-boardRotation} ${sx(0)} ${sy(0)})`">
      <!-- 板内细网格参考：中线 -->
      <line
        :x1="sx(-half)" :y1="sy(0)" :x2="sx(half)" :y2="sy(0)"
        stroke="var(--hairline)" stroke-width="0.25"
      />
      <line
        :x1="sx(0)" :y1="sy(-half)" :x2="sx(0)" :y2="sy(half)"
        stroke="var(--hairline)" stroke-width="0.25"
      />
      <text
        v-for="m in compassMarks"
        :key="m.label"
        :x="sx(m.x)"
        :y="sy(m.y)"
        text-anchor="middle"
        dominant-baseline="central"
        font-size="4.6"
        font-weight="700"
        fill="var(--text-secondary)"
        stroke="#fff"
        stroke-width="1.1"
        paint-order="stroke"
      >{{ m.label }}</text>
      <!-- 板上指北箭头（N 字母内侧，避开文字） -->
      <polygon
        :points="`${sx(0)},${sy(half - 20)} ${sx(-1.6)},${sy(half - 25)} ${sx(1.6)},${sy(half - 25)}`"
        fill="var(--text-secondary)"
      />
    </g>

    <!-- 真北外部参照（不随板转，用于看出板的偏转） -->
    <g v-if="Math.abs(boardRotation) > 0.01">
      <line
        :x1="sx(0)" :y1="MARGIN - 14" :x2="sx(0)" :y2="MARGIN - 5"
        stroke="var(--series-violet)" stroke-width="0.6"
      />
      <polygon
        :points="`${sx(0)},${MARGIN - 15} ${sx(-1.8)},${MARGIN - 9.5} ${sx(1.8)},${MARGIN - 9.5}`"
        fill="var(--series-violet)"
      />
      <text
        :x="sx(0)" :y="MARGIN - 17"
        text-anchor="middle" font-size="4" fill="var(--series-violet)"
      >真北</text>
    </g>

    <!-- 旧板刻线（虚线红，固连在板坐标内） -->
    <g v-if="showLegacy">
      <line
        v-for="l in legacyHourLines"
        :key="`legacy-${l.hour}`"
        :x1="sx(l.inner.x)" :y1="sy(l.inner.y)"
        :x2="sx(l.outer.x)" :y2="sy(l.outer.y)"
        stroke="var(--legacy-line)"
        stroke-width="0.45"
        stroke-dasharray="2.2 1.6"
      />
      <text
        v-for="l in legacyHourLines.filter((x) => !NO_LABEL_HOURS.has(x.hour))"
        :key="`legacy-t-${l.hour}`"
        :x="sx(l.outer.x * 1.04)" :y="sy(l.outer.y * 1.04)"
        text-anchor="middle" dominant-baseline="central"
        font-size="3.4" fill="var(--legacy-line)"
      >旧{{ l.hour }}</text>
    </g>

    <!-- 当前纬度的极轴针刻线（实线灰，绑定太阳时整数点） -->
    <g v-if="gnomonKind === 'polar'">
      <line
        v-for="l in hourLines"
        :key="`hl-${l.hour}`"
        :x1="sx(l.inner.x)" :y1="sy(l.inner.y)"
        :x2="sx(l.outer.x)" :y2="sy(l.outer.y)"
        stroke="var(--hour-line)"
        stroke-width="0.5"
      />
      <text
        v-for="l in hourLines.filter((x) => !NO_LABEL_HOURS.has(x.hour))"
        :key="`hl-t-${l.hour}`"
        :x="sx(l.outer.x * 1.07)" :y="sy(l.outer.y * 1.07)"
        text-anchor="middle" dominant-baseline="central"
        font-size="3.8" font-weight="600" fill="var(--hour-line)"
      >{{ l.hour }}</text>
    </g>

    <!-- 白天轨迹 -->
    <g v-if="viewMode === 'track' && !polarNight">
      <polyline
        v-for="(seg, i) in trackSegments"
        :key="`seg-${i}`"
        :points="seg.map((p) => pt(p.point!)).join(' ')"
        fill="none"
        stroke="var(--shadow-track)"
        stroke-width="0.7"
      />
      <circle
        v-for="p in onBoardPoints"
        :key="`tp-${p.solarMinuteOfDay}`"
        :cx="sx(p.point!.x)" :cy="sy(p.point!.y)"
        r="1.1"
        fill="var(--shadow-track)"
        stroke="#fff" stroke-width="0.3"
      >
        <title>太阳时 {{ Math.floor(p.solarMinuteOfDay / 60) }}:{{ String(p.solarMinuteOfDay % 60).padStart(2, '0') }}</title>
      </circle>
      <!--
        出界方向：虚线到板边，箭头止于板边不伸出。
        同一侧只保留一个边名标签（具体时刻在读数表格里），避免多个标签重叠。
      -->
      <g v-for="(p, idx) in exitPoints" :key="`ex-${p.solarMinuteOfDay}`">
        <line
          :x1="sx(0)" :y1="sy(0)"
          :x2="sx(p.exit!.exit.x * 0.97)" :y2="sy(p.exit!.exit.y * 0.97)"
          stroke="var(--series-orange)" stroke-width="0.45"
          stroke-dasharray="1.4 1.4"
          marker-end="url(#arrow-orange)"
        />
        <text
          v-if="exitPoints.findIndex((q) => q.exit!.edge === p.exit!.edge) === idx"
          :x="sx(p.exit!.exit.x * 0.82)" :y="sy(p.exit!.exit.y * 0.82)"
          text-anchor="middle" dominant-baseline="central"
          font-size="4" font-weight="700" fill="var(--series-orange)"
        >出{{ p.exit!.edge }} 方向</text>
      </g>
    </g>

    <!-- 单时刻影子 -->
    <g v-if="viewMode === 'single' && single && single.point">
      <line
        :x1="sx(0)" :y1="sy(0)"
        :x2="sx(single.point.x)" :y2="sy(single.point.y)"
        :stroke="single.status === 'off-board' ? 'var(--series-orange)' : 'var(--shadow)'"
        :stroke-width="single.status === 'off-board' ? 0.7 : 0.9"
        :stroke-dasharray="single.status === 'off-board' ? '2 1.5' : 'none'"
      />
      <circle
        v-if="single.status === 'on-board'"
        :cx="sx(single.point.x)" :cy="sy(single.point.y)"
        r="1.8" fill="var(--shadow)" stroke="#fff" stroke-width="0.4"
      />
      <template v-else>
        <circle
          :cx="sx(single.point.x * 0.985)" :cy="sy(single.point.y * 0.985)"
          r="1.4" fill="var(--series-orange)"
        />
        <text
          :x="sx(exitLabelAnchor(single.point).x)"
          :y="sy(exitLabelAnchor(single.point).y)"
          text-anchor="middle" dominant-baseline="central"
          font-size="4" font-weight="700" fill="var(--series-orange)"
        >影尖出界 · 方位 {{ single.azimuth.toFixed(0) }}°</text>
      </template>
    </g>

    <!-- 晷针：俯视图（极轴针沿子午线、垂直针用同心圆表示） -->
    <g>
      <circle :cx="sx(0)" :cy="sy(0)" r="1.4" fill="var(--gnomon)" />
      <template v-if="gnomonKind === 'polar'">
        <line
          :x1="sx(0)" :y1="sy(0)"
          :x2="sx(lat >= 0 ? 10 : -10)" :y2="sy(0)"
          stroke="var(--gnomon)" stroke-width="1.6" stroke-linecap="round"
        />
        <polygon
          :points="lat >= 0
            ? `${sx(10)},${sy(0)} ${sx(7.4)},${sy(-1.7)} ${sx(7.4)},${sy(1.7)}`
            : `${sx(-10)},${sy(0)} ${sx(-7.4)},${sy(-1.7)} ${sx(-7.4)},${sy(1.7)}`"
          fill="var(--gnomon)"
        />
      </template>
      <circle
        v-else
        :cx="sx(0)" :cy="sy(0)" r="3.2"
        fill="none" stroke="var(--gnomon)" stroke-width="0.5"
      />
    </g>

    <!-- 核尺 -->
    <g>
      <line
        :x1="sx(-50)" :y1="sy(rulerY)" :x2="sx(50)" :y2="sy(rulerY)"
        stroke="var(--text-primary)" stroke-width="0.4"
      />
      <line
        v-for="t in rulerTicks.ticks"
        :key="t.mm"
        :x1="sx(t.mm - 50)" :y1="sy(rulerY)"
        :x2="sx(t.mm - 50)" :y2="sy(rulerY + (t.major ? 3.2 : 1.8))"
        stroke="var(--text-primary)" stroke-width="0.35"
      />
      <text
        :x="sx(-50)" :y="sy(rulerY + 6.5)"
        text-anchor="middle" font-size="3.4" fill="var(--text-secondary)"
      >0</text>
      <text
        :x="sx(0)" :y="sy(rulerY + 6.5)"
        text-anchor="middle" font-size="3.4" fill="var(--text-secondary)"
      >50 mm</text>
      <text
        :x="sx(50)" :y="sy(rulerY + 6.5)"
        text-anchor="middle" font-size="3.4" fill="var(--text-secondary)"
      >100 mm 核尺</text>
    </g>

    <defs>
      <marker
        id="arrow-orange" viewBox="0 0 10 10" refX="8" refY="5"
        markerWidth="5" markerHeight="5" orient="auto-start-reverse"
      >
        <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--series-orange)" />
      </marker>
    </defs>
  </svg>
</template>

<style scoped>
/* SVG 始终填满舞台：屏幕舞台是缩放后的 px，打印舞台是物理 mm，
   两者都通过 viewBox 等比映射，保证打印尺寸由毫米锁定、与屏幕缩放无关。 */
.dial-svg {
  width: 100%;
  height: auto;
  display: block;
}
</style>

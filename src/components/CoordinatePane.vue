<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { VIEW, clientToLogical, type Rect } from '../display/stage'
import type { Point } from '../core/geometry'
import type { DemoStore, Row } from '../store'
import ResidualArrow from './ResidualArrow.vue'

const props = defineProps<{
  store: DemoStore
  /** Which pane: the before pane shows raw readings, the after pane shows corrected ones. */
  mode: 'before' | 'after'
  /** Show the crosshair pointer readout + tap capture. */
  interactive?: boolean
}>()

const emit = defineEmits<{ tap: [point: Point] }>()

const s = props.store
const svgEl = ref<SVGSVGElement | null>(null)
const pointerText = ref('—')
const paneWidth = ref(0)
let resizeObserver: ResizeObserver | null = null

onMounted(() => {
  if (!svgEl.value) return
  resizeObserver = new ResizeObserver((entries) => {
    paneWidth.value = entries[0]?.contentRect.width ?? 0
  })
  resizeObserver.observe(svgEl.value)
  paneWidth.value = svgEl.value.getBoundingClientRect().width
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
})

/** Logical-to-screen scaling purely for the footnote. */
const displayScaleText = computed(() => {
  if (paneWidth.value <= 0) return '—'
  const pxPerLogical = paneWidth.value / 1080
  return `${pxPerLogical.toFixed(2)} px / 逻辑单位`
})

function toLogical(event: PointerEvent): Point | null {
  const el = svgEl.value
  if (!el) return null
  const r = el.getBoundingClientRect()
  const rect: Rect = { left: r.left, top: r.top, width: r.width, height: r.height }
  return clientToLogical(rect, event.clientX, event.clientY)
}

function onMove(event: PointerEvent) {
  const p = toLogical(event)
  if (p) pointerText.value = `${p.x.toFixed(1)}, ${p.y.toFixed(1)}`
}

function onTap(event: PointerEvent) {
  if (!props.interactive) return
  const p = toLogical(event)
  if (p) emit('tap', p)
}

/** Drawable rows: in before mode only measured readings, raw position. */
const drawable = computed(() =>
  s.rows.filter((r) => r.raw !== null && (r.kind !== 'calibration' || r.captured)),
)

const pointFor = (r: Row): Point | null => {
  if (props.mode === 'before') return r.raw
  return r.corrected
}

const valueFor = (r: Row): number | null =>
  props.mode === 'before' ? r.beforeError : r.residual

const measuredCalCount = computed(() => drawable.value.filter((r) => r.kind === 'calibration').length)

const visibleArrows = computed(() =>
  drawable.value.filter((r) => pointFor(r) && !(r.kind === 'calibration' && r.excluded)),
)

const showValue = (r: Row) => {
  const v = valueFor(r)
  return v !== null && v >= 3 && r.kind !== 'probe'
}

const readings = computed(() =>
  drawable.value
    .filter((r) => pointFor(r))
    .sort((a, b) => (a.kind === 'test' ? 1 : 0) - (b.kind === 'test' ? 1 : 0)),
)
</script>

<template>
  <article class="pane panel">
    <header class="pane-head">
      <div>
        <h3 class="pane-title">
          <span class="key-dot" :style="{ background: mode === 'before' ? 'var(--series-2)' : 'var(--series-3)' }" />
          {{ mode === 'before' ? '标定前' : '标定后' }}
        </h3>
        <p class="pane-sub">
          {{
            mode === 'before'
              ? '设备上报的原始触点：在哪就是哪，没有经过任何换算。'
              : '把每个读数代入标定矩阵后的落点；细箭头是剩余误差。'
          }}
        </p>
      </div>
    </header>

    <div class="stage-wrap" :class="{ tap: interactive }">
      <svg
        ref="svgEl"
        class="stage"
        :viewBox="`${VIEW.x} ${VIEW.y} ${VIEW.width} ${VIEW.height}`"
        preserveAspectRatio="xMidYMid meet"
        :role="interactive ? 'button' : 'img'"
        :aria-label="interactive ? '点击目标点进行采样' : `标定${mode === 'before' ? '前' : '后'}的触点分布`"
        @pointermove="onMove"
        @pointerdown="onTap"
      >
        <g aria-hidden="true">
          <rect x="0" y="0" width="1000" height="600" fill="var(--surface-1)" />
          <g stroke="var(--grid)" stroke-width="1">
            <line
              v-for="x in [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]"
              :key="`v${x}`"
              :x1="x"
              y1="0"
              :x2="x"
              y2="600"
            />
            <line
              v-for="y in [0, 100, 200, 300, 400, 500, 600]"
              :key="`h${y}`"
              x1="0"
              :y1="y"
              x2="1000"
              :y2="y"
            />
          </g>
          <rect x="0" y="0" width="1000" height="600" fill="none" stroke="var(--axis)" stroke-width="1.2" />
          <g stroke="var(--text-muted)" stroke-width="1" opacity="0.55">
            <path d="M 18 0 L 18 18 L 0 18" />
            <path d="M 982 0 L 982 18 L 1000 18" />
            <path d="M 0 582 L 18 582 L 18 600" />
            <path d="M 1000 582 L 982 582 L 982 600" />
          </g>
        </g>

        <!-- targets -->
        <g>
          <g v-for="r in drawable" :key="`t-${r.id}`">
            <template v-if="r.kind === 'calibration'">
              <circle
                :cx="r.target.x"
                :cy="r.target.y"
                r="9"
                fill="var(--surface-1)"
                :stroke="r.excluded ? 'var(--text-muted)' : 'var(--series-1)'"
                stroke-width="2"
                :stroke-dasharray="r.excluded ? '4 3' : undefined"
                :opacity="r.excluded ? 0.5 : 1"
              />
            </template>
            <template v-else-if="r.kind === 'test'">
              <rect
                :x="r.target.x - 8"
                :y="r.target.y - 8"
                width="16"
                height="16"
                :transform="`rotate(45 ${r.target.x} ${r.target.y})`"
                fill="var(--surface-1)"
                stroke="var(--series-7)"
                stroke-width="2"
              />
            </template>
            <template v-else>
              <rect
                :x="r.target.x - 5"
                :y="r.target.y - 5"
                width="10"
                height="10"
                fill="none"
                stroke="var(--text-muted)"
                stroke-width="1.5"
              />
            </template>
            <text
              :x="r.target.x"
              :y="r.target.y - (r.kind === 'test' ? 18 : 16)"
              text-anchor="middle"
              font-size="11.5"
              font-weight="600"
              fill="var(--text-secondary)"
              :opacity="r.excluded ? 0.55 : 1"
            >
              {{ r.label }}
            </text>
          </g>
        </g>

        <!-- raw ghost under the corrected view -->
        <g v-if="mode === 'after'" aria-hidden="true">
          <circle
            v-for="r in drawable.filter((x) => x.raw)"
            :key="`g-${r.id}`"
            :cx="r.raw!.x"
            :cy="r.raw!.y"
            r="3.5"
            fill="var(--series-2)"
            opacity="0.32"
          />
        </g>

        <!-- arrows -->
        <g>
          <ResidualArrow
            v-for="r in visibleArrows"
            :key="`a-${r.id}`"
            :from="pointFor(r)!"
            :to="r.target"
            :show-value="showValue(r)"
            :head="7"
            :tone="r.kind === 'test' ? 'neutral' : undefined"
            :label="`${r.label} ${mode === 'before' ? '未标定误差' : '剩余误差'}`"
          />
          <line
            v-for="r in drawable.filter((x) => x.kind === 'calibration' && x.excluded && pointFor(x))"
            :key="`x-${r.id}`"
            :x1="pointFor(r)!.x"
            :y1="pointFor(r)!.y"
            :x2="r.target.x"
            :y2="r.target.y"
            stroke="var(--text-muted)"
            stroke-width="1.5"
            stroke-dasharray="4 4"
            opacity="0.7"
          />
        </g>

        <!-- reading dots -->
        <g>
          <g v-for="r in readings" :key="`d-${r.id}`">
            <circle
              :cx="pointFor(r)!.x"
              :cy="pointFor(r)!.y"
              r="6.5"
              :fill="
                r.kind === 'test'
                  ? 'var(--series-7)'
                  : r.kind === 'probe'
                    ? 'var(--text-muted)'
                    : mode === 'before'
                      ? 'var(--series-2)'
                      : 'var(--series-3)'
              "
              stroke="var(--surface-1)"
              stroke-width="2"
              :opacity="r.kind === 'calibration' && r.excluded ? 0.4 : 1"
            />
            <g v-if="r.bit" :transform="`translate(${pointFor(r)!.x + 8} ${pointFor(r)!.y - 6})`">
              <path d="M 0 0 L 11 0 L 5.5 8 Z" fill="var(--status-critical)" />
            </g>
          </g>
        </g>
      </svg>

      <div v-if="interactive" class="crosshair-hint">点击任一目标点 = 重新采一点</div>
      <output class="readout">{{ pointerText }}</output>
    </div>

    <footer class="pane-foot">
      <span class="muted">采样点 {{ measuredCalCount }} / {{ s.calibrationRows.length }} · 显示 {{ displayScaleText }}</span>
      <span v-if="mode === 'after' && !s.reliable" class="foot-warn">矩阵不可靠：不显示校正落点</span>
    </footer>
  </article>
</template>

<style scoped>
.pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
}

.pane-head {
  padding: 12px 14px 6px;
}

.pane-title {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
  display: flex;
  align-items: center;
  gap: 7px;
}

.key-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
}

.pane-sub {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.stage-wrap {
  position: relative;
  width: 100%;
  background: var(--surface-1);
}

.stage {
  display: block;
  width: 100%;
  height: auto;
  aspect-ratio: 1080 / 680;
  touch-action: manipulation;
}

.stage-wrap.tap {
  cursor: crosshair;
}

.crosshair-hint,
.readout {
  position: absolute;
  padding: 2px 7px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--surface-1) 88%, transparent);
  font-size: 11px;
  pointer-events: none;
}

.crosshair-hint {
  left: 10px;
  top: 10px;
  border: 1px solid var(--border);
  color: var(--text-secondary);
}

.readout {
  right: 10px;
  bottom: 8px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.pane-foot {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 14px 10px;
  font-size: 11.5px;
}

.foot-warn {
  color: var(--bad-text);
}
</style>

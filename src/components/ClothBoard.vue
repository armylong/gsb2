<script setup lang="ts">
import { computed } from 'vue'
import type { ClothProject, Hole, Side, Stitch, StitchConflict, Thread } from '../domain/types'
import {
  BOARD_H,
  BOARD_W,
  MARGIN_X,
  makeHoles,
  pointOnSide,
} from '../domain/geometry'

const props = defineProps<{
  project: ClothProject
  side: Side
  activeThreadId: string
  /** 回放当前针下标,-1 = 尚未起针 */
  playIndex: number
  selectedHoleId: number | null
  conflicts: StitchConflict[]
  showOrder: boolean
}>()

const emit = defineEmits<{
  (e: 'hole-click', holeId: number): void
}>()

const holes = computed<Hole[]>(() => makeHoles(props.project.cols, props.project.rows))

function pos(holeId: number) {
  const hole = holes.value.find((h) => h.id === holeId)
  if (!hole) return { x: 0, y: 0 }
  return pointOnSide(hole, props.project.cols, props.project.rows, props.side)
}

interface Seg {
  id: string
  x1: number
  y1: number
  x2: number
  y2: number
  color: string
  onBack: boolean
  threadId: string
  /** 线段位于第几针之后(0 起),用于回放进度对比 */
  afterIndex: number
}

const segments = computed<Seg[]>(() => {
  const out: Seg[] = []
  for (const thread of props.project.threads) {
    for (let i = 1; i < thread.stitches.length; i++) {
      const prev = thread.stitches[i - 1]
      const cur = thread.stitches[i]
      const segSide: Side = prev.dir === 'down' ? 'back' : 'front'
      if (segSide !== props.side) continue
      const a = pos(prev.holeId)
      const b = pos(cur.holeId)
      out.push({
        id: `${thread.id}-seg-${i}`,
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        color: thread.color,
        onBack: props.side === 'back',
        threadId: thread.id,
        afterIndex: i - 1,
      })
    }
  }
  return out
})

interface StitchMark {
  stitch: Stitch
  thread: Thread
  order: number
  x: number
  y: number
  arrives: boolean
  active: boolean
}

const marks = computed<StitchMark[]>(() => {
  const out: StitchMark[] = []
  for (const thread of props.project.threads) {
    thread.stitches.forEach((stitch, i) => {
      const p = pos(stitch.holeId)
      const arrives =
        (stitch.dir === 'down' && props.side === 'back') ||
        (stitch.dir === 'up' && props.side === 'front')
      out.push({
        stitch,
        thread,
        order: i + 1,
        x: p.x,
        y: p.y,
        arrives,
        active: thread.id === props.activeThreadId,
      })
    })
  }
  return out
})

const activeThread = computed(() =>
  props.project.threads.find((t) => t.id === props.activeThreadId),
)

const currentStitch = computed<Stitch | null>(() => {
  if (!activeThread.value || props.playIndex < 0) return null
  return activeThread.value.stitches[props.playIndex] ?? null
})

const startStitch = computed<Stitch | null>(() => {
  if (!activeThread.value || activeThread.value.stitches.length === 0) return null
  return activeThread.value.stitches[0]
})

const conflictHoleIds = computed(() => {
  const ids = new Set<number>()
  for (const c of props.conflicts) {
    const thread = props.project.threads.find((t) => t.id === c.threadId)
    const right = thread?.stitches[c.index + 1]
    if (right) ids.add(right.holeId)
  }
  return ids
})

function segClass(seg: Seg): string {
  if (seg.threadId !== props.activeThreadId) return 'seg other-thread'
  if (props.playIndex < 0) return 'seg future'
  return seg.afterIndex < props.playIndex ? 'seg past' : 'seg future'
}

function markClass(mark: StitchMark): string {
  if (!mark.active) return 'mark other-thread'
  if (props.playIndex < 0) return 'mark future'
  return mark.order - 1 <= props.playIndex ? 'mark past' : 'mark future'
}

function onHole(holeId: number) {
  emit('hole-click', holeId)
}

const boardLabel = computed(() =>
  props.side === 'front' ? '正面(朝上的一面)' : '反面(翻过去后:上下不变,左右对调)',
)
</script>

<template>
  <div class="board-wrap">
    <div class="board-head">
      <span class="board-title">{{ boardLabel }}</span>
      <span class="board-orient">
        {{ side === 'front' ? '左' : '右' }} · 方位 · {{ side === 'front' ? '右' : '左' }}
      </span>
    </div>
    <svg
      :viewBox="`0 0 ${BOARD_W} ${BOARD_H}`"
      class="cloth-svg"
      role="img"
      :aria-label="boardLabel"
    >
      <rect
        x="8"
        y="8"
        :width="BOARD_W - 16"
        :height="BOARD_H - 16"
        rx="18"
        class="cloth-bg"
      />
      <!-- 针脚定位参考虚线 -->
      <g class="guide">
        <line
          v-for="h in holes"
          :key="`gx-${h.id}`"
          :x1="MARGIN_X"
          :x2="BOARD_W - MARGIN_X"
          :y1="pointOnSide(h, project.cols, project.rows, side).y"
          :y2="pointOnSide(h, project.cols, project.rows, side).y"
        />
      </g>

      <!-- 线段 -->
      <g>
        <line
          v-for="seg in segments"
          :key="seg.id"
          :x1="seg.x1"
          :y1="seg.y1"
          :x2="seg.x2"
          :y2="seg.y2"
          :stroke="seg.color"
          :stroke-dasharray="seg.onBack ? '9 7' : undefined"
          :class="segClass(seg)"
        />
      </g>

      <!-- 扎结 -->
      <g v-for="knot in project.knots" :key="knot.id">
        <circle
          :cx="pos(knot.holeId).x"
          :cy="pos(knot.holeId).y"
          r="16"
          class="knot-ring"
        />
        <text
          :x="pos(knot.holeId).x"
          :y="pos(knot.holeId).y - 20"
          text-anchor="middle"
          class="knot-label"
        >
          结@{{ knot.holeId }}
        </text>
      </g>

      <!-- 冲突 -->
      <g v-for="holeId in conflictHoleIds" :key="`cf-${holeId}`">
        <circle :cx="pos(holeId).x" :cy="pos(holeId).y" r="19" class="conflict-ring" />
        <text
          :x="pos(holeId).x"
          :y="pos(holeId).y + 30"
          text-anchor="middle"
          class="conflict-label"
        >
          衔接冲突
        </text>
      </g>

      <!-- 针位记号:实心=线头到达此面,空心=线头离开此面 -->
      <g v-for="mark in marks" :key="mark.stitch.id">
        <circle
          :cx="mark.x"
          :cy="mark.y"
          r="5.5"
          :fill="mark.arrives ? mark.thread.color : '#fffdf6'"
          :stroke="mark.thread.color"
          :stroke-width="mark.arrives ? 1.5 : 2.2"
          :class="markClass(mark)"
        />
        <text
          v-if="showOrder && mark.active"
          :x="mark.x + 11"
          :y="mark.y - 9"
          class="order-badge"
          :fill="mark.thread.color"
          :class="markClass(mark)"
        >
          {{ mark.order }}
        </text>
      </g>

      <!-- 起针前的线尾(还没回放时提示线头在哪一面) -->
      <g v-if="startStitch && playIndex < 0">
        <circle
          :cx="pos(startStitch.holeId).x"
          :cy="pos(startStitch.holeId).y"
          r="9"
          class="start-tail"
          :stroke="activeThread?.color"
        />
      </g>

      <!-- 回放当前针:脉冲圈 + 孔号强调 -->
      <g v-if="currentStitch">
        <circle
          :cx="pos(currentStitch.holeId).x"
          :cy="pos(currentStitch.holeId).y"
          r="13"
          class="current-ring"
          :stroke="activeThread?.color"
        />
      </g>

      <!-- 孔(最上层,保证点击命中) -->
      <g>
        <template v-for="hole in holes" :key="hole.id">
          <circle
            :cx="pointOnSide(hole, project.cols, project.rows, side).x"
            :cy="pointOnSide(hole, project.cols, project.rows, side).y"
            r="16"
            class="hole-hit"
            @click="onHole(hole.id)"
          />
          <circle
            :cx="pointOnSide(hole, project.cols, project.rows, side).x"
            :cy="pointOnSide(hole, project.cols, project.rows, side).y"
            r="10.5"
            class="hole-ring"
            :class="{ selected: selectedHoleId === hole.id }"
            @click="onHole(hole.id)"
          />
          <text
            :x="pointOnSide(hole, project.cols, project.rows, side).x"
            :y="pointOnSide(hole, project.cols, project.rows, side).y + 4"
            text-anchor="middle"
            class="hole-num"
            @click="onHole(hole.id)"
          >
            {{ hole.id }}
          </text>
        </template>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.board-wrap {
  border: 1px solid #d8cfbb;
  border-radius: 16px;
  background: #fbf7ec;
  padding: 10px 12px 14px;
  min-width: 0;
}
.board-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin: 2px 4px 8px;
}
.board-title {
  font-weight: 700;
  color: #5f543c;
}
.board-orient {
  font-size: 12px;
  color: #94886e;
}
.cloth-svg {
  width: 100%;
  height: auto;
  display: block;
}
.cloth-bg {
  fill: #f6f1e2;
  stroke: #d8cfbb;
  stroke-width: 1.5;
}
.guide line {
  stroke: #e3dac5;
  stroke-width: 1;
  stroke-dasharray: 3 6;
}
.seg {
  stroke-width: 3.2;
  stroke-linecap: round;
  transition: opacity 0.25s ease;
}
.seg.past {
  opacity: 1;
}
.seg.future {
  opacity: 0.22;
}
.seg.other-thread {
  opacity: 0.32;
  stroke-width: 2.4;
}
.mark {
  transition: opacity 0.25s ease;
}
.mark.past {
  opacity: 1;
}
.mark.future {
  opacity: 0.35;
}
.mark.other-thread {
  opacity: 0.4;
}
.order-badge {
  font-size: 11px;
  font-weight: 700;
}
.hole-hit {
  fill: transparent;
  cursor: pointer;
}
.hole-ring {
  fill: #fffdf6;
  stroke: #9a8f76;
  stroke-width: 1.6;
  pointer-events: none;
}
.hole-ring.selected {
  stroke: #1f6fb2;
  stroke-width: 3;
}
.hole-num {
  font-size: 11px;
  fill: #5d5341;
  pointer-events: none;
  user-select: none;
}
.knot-ring {
  fill: rgba(179, 64, 31, 0.08);
  stroke: #b3401f;
  stroke-width: 2.5;
  stroke-dasharray: 4 3;
  pointer-events: none;
}
.knot-label {
  font-size: 11px;
  font-weight: 700;
  fill: #b3401f;
  pointer-events: none;
}
.conflict-ring {
  fill: rgba(224, 40, 40, 0.07);
  stroke: #e02828;
  stroke-width: 2.5;
  pointer-events: none;
}
.conflict-label {
  font-size: 10px;
  font-weight: 700;
  fill: #e02828;
  pointer-events: none;
}
.start-tail {
  fill: rgba(255, 255, 255, 0.55);
  stroke-width: 2;
  stroke-dasharray: 3 3;
  pointer-events: none;
}
.current-ring {
  fill: none;
  stroke-width: 3;
  animation: pulse 1.1s ease-in-out infinite;
  pointer-events: none;
}
@keyframes pulse {
  0%,
  100% {
    opacity: 0.95;
    r: 12;
  }
  50% {
    opacity: 0.35;
    r: 16;
  }
}
</style>

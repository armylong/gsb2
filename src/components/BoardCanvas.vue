<script setup lang="ts">
import { computed } from 'vue'
import type { Board, Placement, SignType } from '../types'
import {
  placementRect,
  notchRect,
  formatMm,
  rectMargins,
  smallestMarginSide,
  cutDirectionLabel,
  grainAxis,
} from '../geometry'
import { state, typesById, issuesOf, cutPreview } from '../store'
import { drag, boardEls, beginDrag } from '../drag'

const props = defineProps<{ board: Board }>()

const pad = 46

const placements = computed(() =>
  state.placements
    .filter((p) => p.boardId === props.board.id)
    .map((p) => {
      const type = typesById.value.get(p.typeId)
      return type ? { placement: p, type, rect: placementRect(p, type) } : null
    })
    .filter((x): x is { placement: Placement; type: SignType; rect: ReturnType<typeof placementRect> } => x !== null),
)


const dragging = computed(() => drag.current)

// 只在拖动悬停到本板时藏起原牌；移到别的板上时，本板的牌仍留在原位
const hiddenId = computed(() =>
  dragging.value?.boardId === props.board.id ? dragging.value.placementId : null,
)
const otherPlacements = computed(() =>
  placements.value.filter((x) => x.placement.id !== hiddenId.value),
)

const issueMap = computed(() => {
  const m = new Map<string, ReturnType<typeof issuesOf>>()
  for (const x of placements.value) {
    const issues = issuesOf(x.placement)
    if (issues.length) m.set(x.placement.id, issues)
  }
  return m
})

const confirmedCut = computed(() => {
  const preview = cutPreview.value
  if (!preview || !state.cut || state.cut.boardId !== props.board.id) return null
  return preview
})

const outsideIssues = computed(() => {
  const out: { id: string; segments: { x1: number; y1: number; x2: number; y2: number }[]; text: string }[] = []
  for (const x of placements.value) {
    const issues = issueMap.value.get(x.placement.id)
    if (!issues) continue
    for (const iss of issues) {
      if (iss.kind === 'outside' || iss.kind === 'notch' || iss.kind === 'hole') {
        out.push({ id: x.placement.id, segments: iss.segments, text: iss.message })
      }
    }
  }
  return out
})

/** 与本牌同一水平带 / 垂直带内的其他实体（牌、缺角、空位），用来找“真正空出来”的位置 */
function blockersFor(
  side: 'left' | 'right' | 'top' | 'bottom',
  selfId: string,
  rect: { x: number; y: number; w: number; h: number },
): { x: number; y: number; w: number; h: number }[] {
  const all = placements.value
    .filter((p) => p.placement.id !== selfId)
    .map((p) => p.rect)
  const features: { x: number; y: number; w: number; h: number }[] = []
  for (const n of props.board.notches) features.push(notchRect(props.board, n))
  for (const h of props.board.holes) features.push(h)
  const horizontal = side === 'left' || side === 'right'
  return [...all, ...features].filter((r) =>
    horizontal
      ? r.y < rect.y + rect.h - 0.001 && r.y + r.h > rect.y + 0.001
      : r.x < rect.x + rect.w - 0.001 && r.x + r.w > rect.x + 0.001,
  )
}

/** 空隙标注：数值是牌到纸板边的距离；标签放在这一侧真正空出来的地方，避免压到别的牌 */
function marginLine(
  side: 'left' | 'top' | 'right' | 'bottom',
  selfId: string,
  rect: { x: number; y: number; w: number; h: number },
): { x1: number; y1: number; x2: number; y2: number; labelX: number; labelY: number; value: number } | null {
  const m = rectMargins(rect, props.board)
  if (m[side] <= 0.001) return null
  const blockers = blockersFor(side, selfId, rect)
  const edgeX = rect.x
  const edgeY = rect.y
  const edgeR = rect.x + rect.w
  const edgeB = rect.y + rect.h

  if (side === 'left') {
    let nearest = 0
    for (const r of blockers) {
      const right = r.x + r.w
      if (right <= edgeX + 0.001) nearest = Math.max(nearest, right)
    }
    const y = edgeY + Math.min(24, rect.h / 2)
    return {
      x1: 0,
      y1: y,
      x2: edgeX,
      y2: y,
      labelX: (nearest + edgeX) / 2,
      labelY: y - 5,
      value: m.left,
    }
  }
  if (side === 'right') {
    let nearest = props.board.w
    for (const r of blockers) {
      if (r.x >= edgeR - 0.001) nearest = Math.min(nearest, r.x)
    }
    const y = edgeY + Math.min(24, rect.h / 2)
    return {
      x1: edgeR,
      y1: y,
      x2: props.board.w,
      y2: y,
      labelX: (edgeR + nearest) / 2,
      labelY: y - 5,
      value: m.right,
    }
  }
  if (side === 'top') {
    let nearest = 0
    for (const r of blockers) {
      const bottom = r.y + r.h
      if (bottom <= edgeY + 0.001) nearest = Math.max(nearest, bottom)
    }
    const x = edgeX + Math.min(30, rect.w / 2)
    return {
      x1: x,
      y1: 0,
      x2: x,
      y2: edgeY,
      labelX: x + 8,
      labelY: (nearest + edgeY) / 2 + 3,
      value: m.top,
    }
  }
  let nearest = props.board.h
  for (const r of blockers) {
    if (r.y >= edgeB - 0.001) nearest = Math.min(nearest, r.y)
  }
  const x = edgeX + Math.min(30, rect.w / 2)
  return {
    x1: x,
    y1: edgeB,
    x2: x,
    y2: props.board.h,
    labelX: x + 8,
    labelY: (edgeB + nearest) / 2 + 3,
    value: m.bottom,
  }
}

/** 当前需要标注的空隙（选中/拖动时四边全标，否则只标最近的一边） */
const marginAnnotations = computed(() => {
  const out: {
    id: string
    side: string
    line: { x1: number; y1: number; x2: number; y2: number; labelX: number; labelY: number; value: number }
  }[] = []
  for (const x of placements.value) {
    const isFocus =
      state.selectedId === x.placement.id || dragging.value?.placementId === x.placement.id
    const m = rectMargins(x.rect, props.board)
    let sides: ('left' | 'top' | 'right' | 'bottom')[]
    if (isFocus) {
      sides = ['left', 'right', 'top', 'bottom']
    } else if (state.showAllMargins) {
      const side = smallestMarginSide(m)
      sides = m[side] > 0.001 ? [side] : []
    } else {
      const side = smallestMarginSide(m)
      sides = m[side] <= 12 ? [side] : []
    }
    for (const side of sides) {
      const line = marginLine(side, x.placement.id, x.rect)
      if (line) out.push({ id: x.placement.id, side, line })
    }
  }
  return out
})

/** 纹向线：按牌本身的纹向再叠加摆放角度 */
function grainLines(rect: { x: number; y: number; w: number; h: number }, grain: SignType['grain'], rot: number) {
  const axis = grainAxis(grain, rot as 0 | 90 | 180 | 270)
  if (!axis) return []
  const vertical = axis === 'vertical'
  const lines = []
  for (let i = 1; i <= 4; i++) {
    if (vertical) {
      const x = rect.x + (rect.w * i) / 5
      lines.push({ x1: x, y1: rect.y + 4, x2: x, y2: rect.y + rect.h - 4 })
    } else {
      const y = rect.y + (rect.h * i) / 5
      lines.push({ x1: rect.x + 4, y1: y, x2: rect.x + rect.w - 4, y2: y })
    }
  }
  return lines
}

/** 只为“间隙不足”的问题各标一个数值，标签统一排在预览矩形下方，避免文字叠成一团 */
function gapTags(issues: { kind: string; gap?: number; segments: { x1: number; y1: number; x2: number; y2: number }[] }[]) {
  const out: { x: number; y: number; gap: number; chipX: number; chipY: number }[] = []
  const seen = new Set<string>()
  const d = dragging.value
  for (const iss of issues) {
    if (iss.kind !== 'kerf' || iss.gap === undefined || !iss.segments.length) continue
    const sg = iss.segments[0]
    const key = `${Math.round(sg.x1)}:${Math.round(sg.y1)}:${Math.round(sg.x2)}:${Math.round(sg.y2)}`
    if (seen.has(key)) continue
    seen.add(key)
    const idx = out.length
    // 标签贴在预览框下沿外侧，再按序号往下排；靠近板底时改排到上沿
    const below = d ? d.y + d.h + 10 + idx * 11 : 0
    const above = d ? d.y - 12 - idx * 11 : 0
    const useBelow = below < props.board.h - 4
    const chipY = Math.max(8, useBelow ? below : Math.max(8, above))
    const baseX = d ? d.x : 0
    const chipX = Math.min(props.board.w - 12, Math.max(12, baseX + 14))
    out.push({ x: (sg.x1 + sg.x2) / 2, y: (sg.y1 + sg.y2) / 2, gap: iss.gap, chipX, chipY })
  }
  return out
}

function marginChipWidth(value: number): number {
  const text = value <= 0.001 ? '0' : formatMm(value)
  return Math.max(10, text.length * 4.6 + 5)
}

/** 预览矩形 */
const preview = computed(() => {
  const d = dragging.value
  if (!d || d.boardId !== props.board.id) return null
  return { x: d.x, y: d.y, w: d.w, h: d.h }
})

const cutLine = computed(() => {
  const c = confirmedCut.value
  if (!c) return null
  return c.line.vertical
    ? { x1: c.line.at, y1: 0, x2: c.line.at, y2: props.board.h }
    : { x1: 0, y1: c.line.at, x2: props.board.w, y2: c.line.at }
})

function setBoardEl(el: unknown) {
  if (el instanceof SVGSVGElement) boardEls.set(props.board.id, el)
  else boardEls.delete(props.board.id)
}

function onPointerDown(e: PointerEvent, p: Placement, t: SignType) {
  beginDrag(e, p.id, props.board, t)
}

/** 点在纸板空白处：选中这张板，并取消牌的选择 */
function onBoardPointerDown(e: PointerEvent) {
  state.selectedBoardId = props.board.id
  if ((e.target as Element).closest('.sign')) return
  state.selectedId = null
}
</script>

<template>
  <div class="board-wrap" :class="{ 'is-selected': state.selectedBoardId === board.id }">
    <header class="board-head">
      <div class="board-title">
        <span class="board-name">{{ board.name }}</span>
        <span v-if="board.derivedFrom" class="origin-tag">余料</span>
      </div>
      <span class="board-dim">
        {{ formatMm(board.w) }} × {{ formatMm(board.h) }} mm · {{ placements.length }} 块牌
      </span>
    </header>
    <div v-if="board.derivedFrom" class="origin-line">
      由「{{ board.derivedFrom.boardName }}」{{ cutDirectionLabel(board.derivedFrom.direction) }}切出
      {{ formatMm(board.derivedFrom.thickness) }} mm
    </div>
    <div v-if="board.cutNotes?.length" class="cut-notes">
      本板已切走：{{ board.cutNotes.join('；') }}
    </div>
    <svg
      :ref="setBoardEl"
      class="board-svg"
      :viewBox="`${-pad} ${-pad} ${board.w + pad * 2} ${board.h + pad * 2}`"
      :style="{ width: `${(board.w + pad * 2) * state.zoom}px`, height: `${(board.h + pad * 2) * state.zoom}px` }"
      @pointerdown="onBoardPointerDown"
    >
      <defs>
        <pattern :id="`grain-${board.id}`" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(0)">
          <path d="M0 4.5 H9" stroke="#00000010" stroke-width="0.8" />
        </pattern>
        <pattern :id="`hatch-${board.id}`" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <path d="M0 0 V6" stroke="#d64545" stroke-width="1.1" />
        </pattern>
      </defs>

      <!-- 尺寸标尺 -->
      <g class="dim-ruler">
        <line :x1="0" :y1="-16" :x2="board.w" :y2="-16" class="dim-line" />
        <line :x1="0" :y1="-22" :x2="0" :y2="-10" class="dim-tick" />
        <line :x1="board.w" :y1="-22" :x2="board.w" :y2="-10" class="dim-tick" />
        <text :x="board.w / 2" :y="-24" class="dim-text" text-anchor="middle">{{ formatMm(board.w) }}</text>
        <line :x1="-16" :y1="0" :x2="-16" :y2="board.h" class="dim-line" />
        <line :x1="-22" :y1="0" :x2="-10" :y2="0" class="dim-tick" />
        <line :x1="-22" :y1="board.h" :x2="-10" :y2="board.h" class="dim-tick" />
        <text
          :x="-24"
          :y="board.h / 2"
          class="dim-text"
          text-anchor="middle"
          :transform="`rotate(-90 ${-24} ${board.h / 2})`"
        >
          {{ formatMm(board.h) }}
        </text>
      </g>

      <!-- 纸板本体 -->
      <rect :x="0" :y="0" :width="board.w" :height="board.h" class="board-face" />
      <rect
        :x="0"
        :y="0"
        :width="board.w"
        :height="board.h"
        :fill="`url(#grain-${board.id})`"
        class="board-grain"
      />

      <!-- 缺角 -->
      <g class="notches">
        <template v-for="(n, i) in board.notches" :key="`n${i}`">
          <rect
            :x="notchRect(board, n).x"
            :y="notchRect(board, n).y"
            :width="notchRect(board, n).w"
            :height="notchRect(board, n).h"
            class="notch-cut"
          />
          <text
            :x="notchRect(board, n).x + notchRect(board, n).w / 2"
            :y="notchRect(board, n).y + notchRect(board, n).h / 2 + 3"
            class="feature-text"
            text-anchor="middle"
          >
            缺{{ formatMm(n.w) }}×{{ formatMm(n.h) }}
          </text>
        </template>
      </g>

      <!-- 已裁掉空位 -->
      <g class="holes">
        <template v-for="(h, i) in board.holes" :key="`h${i}`">
          <rect :x="h.x" :y="h.y" :width="h.w" :height="h.h" class="hole-cut" />
          <text :x="h.x + h.w / 2" :y="h.y + h.h / 2 + 3" class="feature-text" text-anchor="middle">
            已裁 {{ formatMm(h.w) }}×{{ formatMm(h.h) }}
          </text>
        </template>
      </g>

      <!-- 已放牌子 -->
      <g class="signs">
        <g
          v-for="x in otherPlacements"
          :key="x.placement.id"
          class="sign"
          :class="{
            invalid: issueMap.has(x.placement.id),
            selected: state.selectedId === x.placement.id,
            affected: state.session?.affectedIds.includes(x.placement.id),
          }"
          :data-placement-id="x.placement.id"
          @pointerdown.stop="onPointerDown($event, x.placement, x.type)"
        >
          <rect
            :x="x.rect.x"
            :y="x.rect.y"
            :width="x.rect.w"
            :height="x.rect.h"
            class="sign-body"
            :fill="x.type.color"
            rx="1.5"
          />
          <rect
            :x="x.rect.x"
            :y="x.rect.y"
            :width="x.rect.w"
            :height="x.rect.h"
            class="sign-border"
            rx="1.5"
          />
          <!-- 纹向指示 -->
          <g v-if="x.type.grain !== 'none'" class="grain-lines">
            <line
              v-for="(gl, gi) in grainLines(x.rect, x.type.grain, x.placement.rot)"
              :key="gi"
              :x1="gl.x1"
              :y1="gl.y1"
              :x2="gl.x2"
              :y2="gl.y2"
              class="grain-line"
            />
          </g>
          <text
            v-if="x.rect.w > 40 && x.rect.h > 16"
            :x="x.rect.x + x.rect.w / 2"
            :y="x.rect.y + x.rect.h / 2 - 1"
            class="sign-text"
            text-anchor="middle"
          >
            {{ x.type.name }}
          </text>
          <text
            :x="x.rect.x + x.rect.w / 2"
            :y="x.rect.y + x.rect.h / 2 + 9"
            class="sign-sub"
            text-anchor="middle"
          >
            {{ formatMm(x.rect.w) }}×{{ formatMm(x.rect.h) }} · {{ x.placement.rot }}°
          </text>
          <template v-if="issueMap.has(x.placement.id)">
            <rect
              :x="x.rect.x"
              :y="x.rect.y"
              :width="x.rect.w"
              :height="x.rect.h"
              :fill="`url(#hatch-${board.id})`"
              class="sign-hatch"
              rx="1.5"
            />
          </template>
        </g>
      </g>

      <!-- 空隙标注 -->
      <g class="margins">
        <template v-for="a in marginAnnotations" :key="`${a.id}-${a.side}`">
          <line
            :x1="a.line.x1"
            :y1="a.line.y1"
            :x2="a.line.x2"
            :y2="a.line.y2"
            class="margin-line"
            :class="{ tight: a.line.value <= 0.001 }"
          />
          <g class="margin-chip">
            <rect
              :x="a.line.labelX - marginChipWidth(a.line.value) / 2"
              :y="a.line.labelY - 5"
              :width="marginChipWidth(a.line.value)"
              height="9"
              rx="2.5"
            />
            <text :x="a.line.labelX" :y="a.line.labelY + 1.4" class="margin-text" text-anchor="middle">
              {{ a.line.value <= 0.001 ? '0' : formatMm(a.line.value) }}
            </text>
          </g>
        </template>
      </g>

      <!-- 拖动预览 -->
      <g v-if="preview" class="drag-preview">
        <rect
          :x="preview.x"
          :y="preview.y"
          :width="preview.w"
          :height="preview.h"
          class="preview-body"
          :class="{ ok: dragging!.validation?.valid, bad: dragging!.validation && !dragging!.validation.valid }"
          rx="1.5"
        />
        <text
          :x="preview.x + preview.w / 2"
          :y="preview.y + preview.h - 4"
          class="preview-text"
          text-anchor="middle"
        >
          {{ dragging!.validation?.valid ? '可放置' : '不可放置' }}
        </text>
        <!-- 不合格的分段 -->
        <template v-if="dragging!.validation && !dragging!.validation.valid">
          <template v-for="(iss, k) in dragging!.validation.issues" :key="k">
            <line
              v-for="(s, j) in iss.segments"
              :key="`${k}-${j}`"
              :x1="s.x1"
              :y1="s.y1"
              :x2="s.x2"
              :y2="s.y2"
              class="bad-segment"
            />
          </template>
          <rect
            v-for="(r, k) in dragging!.validation.badRects"
            :key="`br${k}`"
            :x="r.x"
            :y="r.y"
            :width="r.w"
            :height="r.h"
            class="bad-region"
          />
          <!-- 间隙不足处：把实际间距标在空隙下方 -->
          <template v-for="(tag, k) in gapTags(dragging!.validation.issues)" :key="`kf${k}`">
            <g class="gap-tag">
              <circle :cx="tag.x" :cy="tag.y" r="2" />
              <line :x1="tag.x" :y1="tag.y" :x2="tag.chipX" :y2="tag.chipY - 3" class="gap-leader" />
              <rect
                :x="tag.chipX - marginChipWidth(tag.gap) / 2"
                :y="tag.chipY - 7"
                :width="marginChipWidth(tag.gap)"
                height="9.5"
                rx="2.5"
                class="gap-chip"
              />
              <text :x="tag.chipX" :y="tag.chipY + 0.4" text-anchor="middle">{{ formatMm(tag.gap) }}</text>
            </g>
          </template>
        </template>
      </g>

      <!-- 既有不合格分段 -->
      <g v-if="outsideIssues.length" class="bad-existing">
        <template v-for="g in outsideIssues" :key="g.id">
          <line
            v-for="(s, j) in g.segments"
            :key="`${g.id}-${j}`"
            :x1="s.x1"
            :y1="s.y1"
            :x2="s.x2"
            :y2="s.y2"
            class="bad-segment existing"
          />
        </template>
      </g>

      <!-- 切断预览 -->
      <g v-if="confirmedCut" class="cut-overlay">
        <rect
          :x="confirmedCut.offcut.x"
          :y="confirmedCut.offcut.y"
          :width="confirmedCut.offcut.w"
          :height="confirmedCut.offcut.h"
          class="cut-offcut"
        />
        <rect
          v-for="c in confirmedCut.crossed"
          :key="`c-${c.id}`"
          :x="c.rect.x"
          :y="c.rect.y"
          :width="c.rect.w"
          :height="c.rect.h"
          class="cut-crossed"
        />
        <line v-if="cutLine" :x1="cutLine.x1" :y1="cutLine.y1" :x2="cutLine.x2" :y2="cutLine.y2" class="cut-line" />
        <text
          :x="confirmedCut.offcut.x + confirmedCut.offcut.w / 2"
          :y="confirmedCut.offcut.y + confirmedCut.offcut.h / 2 + 4"
          class="cut-text"
          text-anchor="middle"
        >
          余料 {{ formatMm(confirmedCut.offcut.w) }}×{{ formatMm(confirmedCut.offcut.h) }}
        </text>
      </g>

      <!-- 纸板外框（最后绘制以免被牌遮挡） -->
      <rect :x="0" :y="0" :width="board.w" :height="board.h" class="board-outline" />
    </svg>
  </div>
</template>

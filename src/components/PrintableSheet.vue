<script setup lang="ts">
import { computed } from 'vue'
import { state, typesById } from '../store'
import {
  formatMm,
  notchRect,
  placementRect,
  cutDirectionLabel,
  notchText,
  holeText,
  grainAxis,
} from '../geometry'
import type { Board, Placement } from '../types'

interface SignLine {
  index: number
  typeName: string
  x: number
  y: number
  w: number
  h: number
  rot: number
  grain: string
  grainAxis: 'horizontal' | 'vertical' | null
  color: string
}

const sheets = computed(() =>
  state.boards.map((board, bi) => {
    const signs: SignLine[] = []
    const placed = state.placements.filter((p) => p.boardId === board.id)
    placed.forEach((p: Placement, i) => {
      const t = typesById.value.get(p.typeId)
      if (!t) return
      const r = placementRect(p, t)
      signs.push({
        index: i + 1,
        typeName: t.name,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        rot: p.rot,
        grain: t.grain === 'none' ? '—' : t.grain === 'horizontal' ? '横纹' : '竖纹',
        grainAxis: grainAxis(t.grain, p.rot),
        color: t.color,
      })
    })
    return { board, index: bi + 1, signs }
  }),
)

function viewBoxOf(board: Board): string {
  const pad = 30
  return `${-pad} ${-pad} ${board.w + pad * 2} ${board.h + pad * 2}`
}

/** A4 可打印区约 186 × 250 mm；尽量按 1:1 印，放不下才按固定比例缩小 */
const FIT_W = 184
const FIT_H = 250

function scaleOf(board: Board): number {
  const pad = 30
  const s = Math.min(1, FIT_W / (board.w + pad * 2), FIT_H / (board.h + pad * 2))
  return Math.max(0.02, Math.floor(s * 100) / 100)
}

/** 打印尺寸直接用 mm 表示，纸上就是准确比例 */
function printSize(board: Board): { w: string; h: string } {
  const s = scaleOf(board)
  const pad = 30
  return { w: `${((board.w + pad * 2) * s).toFixed(2)}mm`, h: `${((board.h + pad * 2) * s).toFixed(2)}mm` }
}

function scaleLabel(board: Board): string {
  const s = scaleOf(board)
  if (s >= 0.999) return '1 : 1'
  return `${Math.round(s * 100)}%（约 1 : ${Math.round((1 / s) * 10) / 10}）`
}

/** 比例尺：纸上量出来正好 50 mm 的线段，用来核对真实比例 */
function scaleBar(board: Board) {
  const s = scaleOf(board)
  const paperMm = 50
  return { x1: 0, x2: paperMm / s, y: board.h + 18, label: `${paperMm} mm` }
}
</script>

<template>
  <div class="print-sheet">
    <div v-for="sheet in sheets" :key="sheet.board.id" class="print-board" :data-print-board="sheet.board.id">
      <div class="print-head">
        <h3>板 {{ sheet.index }} · {{ sheet.board.name }}</h3>
        <span class="print-dim">
          实际尺寸 {{ formatMm(sheet.board.w) }} × {{ formatMm(sheet.board.h) }} mm · {{ sheet.signs.length }} 块牌
        </span>
      </div>
      <div v-if="sheet.board.derivedFrom" class="print-origin">
        来源：由「{{ sheet.board.derivedFrom.boardName }}」{{ cutDirectionLabel(sheet.board.derivedFrom.direction) }}切出
        {{ formatMm(sheet.board.derivedFrom.thickness) }} mm 的余料
      </div>
      <div class="print-notes">
        缺角：{{ notchText(sheet.board) }} ｜ 已裁空位：{{ holeText(sheet.board) }} ｜
        图上比例 {{ scaleLabel(sheet.board) }}（下方 50 mm 标尺可核对）
      </div>
      <div v-if="sheet.board.cutNotes?.length" class="print-notes">
        本板已切走：{{ sheet.board.cutNotes.join('；') }}
      </div>

      <svg
        class="print-svg"
        :viewBox="viewBoxOf(sheet.board)"
        preserveAspectRatio="xMidYMid meet"
        :style="{ width: printSize(sheet.board).w, height: printSize(sheet.board).h }"
      >
        <rect :x="0" :y="0" :width="sheet.board.w" :height="sheet.board.h" class="p-board" />
        <template v-for="(n, i) in sheet.board.notches" :key="`pn${i}`">
          <rect
            :x="notchRect(sheet.board, n).x"
            :y="notchRect(sheet.board, n).y"
            :width="notchRect(sheet.board, n).w"
            :height="notchRect(sheet.board, n).h"
            class="p-hole"
          />
        </template>
        <template v-for="(h, i) in sheet.board.holes" :key="`ph${i}`">
          <rect :x="h.x" :y="h.y" :width="h.w" :height="h.h" class="p-hole" />
        </template>

        <g v-for="s in sheet.signs" :key="s.index">
          <rect :x="s.x" :y="s.y" :width="s.w" :height="s.h" class="p-sign" :style="{ stroke: s.color }" />
          <text :x="s.x + 4" :y="s.y + 14" class="p-num">{{ s.index }}</text>
          <text :x="s.x + s.w / 2" :y="s.y + s.h / 2 + 3" class="p-label" text-anchor="middle">
            {{ s.rot }}°
          </text>
          <line
            v-if="s.grainAxis === 'horizontal'"
            :x1="s.x + 6"
            :y1="s.y + s.h / 2"
            :x2="Math.min(s.x + s.w - 6, s.x + 26)"
            :y2="s.y + s.h / 2"
            class="p-arrow"
          />
          <line
            v-else-if="s.grainAxis === 'vertical'"
            :x1="s.x + s.w / 2"
            :y1="s.y + 6"
            :x2="s.x + s.w / 2"
            :y2="Math.min(s.y + s.h - 6, s.y + 26)"
            class="p-arrow"
          />
        </g>

        <g class="p-scalebar">
          <line :x1="scaleBar(sheet.board).x1" :y1="scaleBar(sheet.board).y + 6" :x2="scaleBar(sheet.board).x2" :y2="scaleBar(sheet.board).y + 6" />
          <line :x1="scaleBar(sheet.board).x1" :y1="scaleBar(sheet.board).y" :x2="scaleBar(sheet.board).x1" :y2="scaleBar(sheet.board).y + 12" />
          <line :x1="scaleBar(sheet.board).x2" :y1="scaleBar(sheet.board).y" :x2="scaleBar(sheet.board).x2" :y2="scaleBar(sheet.board).y + 12" />
          <text :x="scaleBar(sheet.board).x2 + 4" :y="scaleBar(sheet.board).y + 8">{{ scaleBar(sheet.board).label }}</text>
        </g>
      </svg>

      <table class="print-table">
        <thead>
          <tr>
            <th>#</th>
            <th>牌名</th>
            <th>位置 X,Y (mm)</th>
            <th>实占 (mm)</th>
            <th>方向</th>
            <th>纹向</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in sheet.signs" :key="s.index">
            <td>{{ s.index }}</td>
            <td>{{ s.typeName }}</td>
            <td>{{ formatMm(s.x) }} , {{ formatMm(s.y) }}</td>
            <td>{{ formatMm(s.w) }} × {{ formatMm(s.h) }}</td>
            <td>{{ s.rot }}°</td>
            <td>{{ s.grain }}</td>
          </tr>
          <tr v-if="!sheet.signs.length">
            <td colspan="6" class="p-empty">这张板还没排牌</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

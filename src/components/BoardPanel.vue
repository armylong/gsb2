<script setup lang="ts">
import { computed, reactive } from 'vue'
import { selectedBoard, setBoardDims, setBoardName, addBoardNotch, removeBoardNotch, addBoardHole, removeBoardHole, updateBoardHole, updateBoardNotch, addBoard } from '../store'
import type { Corner } from '../types'

const board = selectedBoard
const nb = reactive<{ corner: Corner; w: number; h: number }>({ corner: 'tl', w: 80, h: 60 })
const nh = reactive<{ x: number; y: number; w: number; h: number }>({ x: 100, y: 100, w: 80, h: 60 })

const corners: { key: Corner; label: string }[] = [
  { key: 'tl', label: '左上' },
  { key: 'tr', label: '右上' },
  { key: 'bl', label: '左下' },
  { key: 'br', label: '右下' },
]

const dims = computed(() => (board.value ? { w: board.value.w, h: board.value.h } : { w: 0, h: 0 }))

function onDims(axis: 'w' | 'h', e: Event) {
  if (!board.value) return
  const v = Number((e.target as HTMLInputElement).value)
  if (!Number.isFinite(v)) return
  setBoardDims(board.value.id, axis === 'w' ? v : board.value.w, axis === 'h' ? v : board.value.h)
}

function onNotchW(i: number, key: 'w' | 'h', e: Event) {
  if (!board.value) return
  const v = Number((e.target as HTMLInputElement).value)
  if (!Number.isFinite(v)) return
  const n = board.value.notches[i]
  updateBoardNotch(board.value.id, i, { ...n, [key]: Math.max(0, v) })
}

function onHole(i: number, key: 'x' | 'y' | 'w' | 'h', e: Event) {
  if (!board.value) return
  const v = Number((e.target as HTMLInputElement).value)
  if (!Number.isFinite(v)) return
  const h = board.value.holes[i]
  updateBoardHole(board.value.id, i, { ...h, [key]: Math.max(0, v) })
}
</script>

<template>
  <section v-if="board" class="panel" data-testid="board-panel">
    <h2>
      纸板
      <button class="btn ghost small add-type" data-testid="add-board" @click="addBoard()">+ 再加一张</button>
    </h2>
    <div class="board-edit">
      <label class="field">
        <span>名称</span>
        <input
          type="text"
          maxlength="24"
          :value="board.name"
          @change="setBoardName(board.id, ($event.target as HTMLInputElement).value)"
        />
      </label>
      <div class="editor-row">
        <label class="field">
          <span>宽</span>
          <div class="input-unit">
            <input type="number" min="40" step="10" :value="dims.w" data-testid="board-w" @change="onDims('w', $event)" />
            <em>mm</em>
          </div>
        </label>
        <label class="field">
          <span>高</span>
          <div class="input-unit">
            <input type="number" min="40" step="10" :value="dims.h" data-testid="board-h" @change="onDims('h', $event)" />
            <em>mm</em>
          </div>
        </label>
      </div>

      <div class="feature-block">
        <div class="feature-title">缺角</div>
        <div v-if="!board.notches.length" class="feature-none">无</div>
        <div v-for="(n, i) in board.notches" :key="`n${i}`" class="feature-row">
          <span class="feature-corner">{{ corners.find((c) => c.key === n.corner)?.label }}</span>
          <input type="number" min="0" :value="n.w" @change="onNotchW(i, 'w', $event)" />
          <span class="times">×</span>
          <input type="number" min="0" :value="n.h" @change="onNotchW(i, 'h', $event)" />
          <button class="btn ghost icon" title="移除缺角" @click="removeBoardNotch(board.id, i)">✕</button>
        </div>
        <div class="feature-add">
          <select v-model="nb.corner">
            <option v-for="c in corners" :key="c.key" :value="c.key">{{ c.label }}</option>
          </select>
          <input v-model.number="nb.w" type="number" min="1" />
          <span class="times">×</span>
          <input v-model.number="nb.h" type="number" min="1" />
          <button class="btn ghost small" data-testid="add-notch" @click="addBoardNotch(board.id, { ...nb })">加</button>
        </div>
      </div>

      <div class="feature-block">
        <div class="feature-title">已裁掉空位</div>
        <div v-if="!board.holes.length" class="feature-none">无</div>
        <div v-for="(h, i) in board.holes" :key="`h${i}`" class="feature-row hole-row">
          <span class="hole-fields">
            <input type="number" min="0" :value="h.x" title="x" @change="onHole(i, 'x', $event)" />
            <input type="number" min="0" :value="h.y" title="y" @change="onHole(i, 'y', $event)" />
            <span class="times">·</span>
            <input type="number" min="1" :value="h.w" title="宽" @change="onHole(i, 'w', $event)" />
            <span class="times">×</span>
            <input type="number" min="1" :value="h.h" title="高" @change="onHole(i, 'h', $event)" />
          </span>
          <button class="btn ghost icon" title="移除空位" @click="removeBoardHole(board.id, i)">✕</button>
        </div>
        <div class="feature-add hole-add">
          <input v-model.number="nh.x" type="number" min="0" title="x" />
          <input v-model.number="nh.y" type="number" min="0" title="y" />
          <input v-model.number="nh.w" type="number" min="1" title="宽" />
          <input v-model.number="nh.h" type="number" min="1" title="高" />
          <button class="btn ghost small" data-testid="add-hole" @click="addBoardHole(board.id, { ...nh })">加</button>
        </div>
        <p class="panel-hint tiny">空位按「x y 宽 高」填写，单位 mm。</p>
      </div>
    </div>
  </section>
</template>

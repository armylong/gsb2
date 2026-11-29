<script setup lang="ts">
import { ref } from 'vue'
import {
  BoardState, DivisionMismatch, analyzeDivisionChange, resizeFrame, ResizeMode,
  setDivisionKeep,
} from '../lib/board'
import { Frac, ONE, frac, add, eq, fmt, reduce } from '../lib/frac'
import { apply, currentBoard } from '../lib/store'
import FracText from './FracText.vue'
import MismatchDialog from './MismatchDialog.vue'

const board = currentBoard
const MAX_DIV = 16

const pendingMismatch = ref<{
  mismatch: DivisionMismatch
  newCount: number
  state: BoardState
} | null>(null)

function changeDivision(axis: 'x' | 'y', delta: number) {
  const cur = axis === 'x' ? board.value.cols : board.value.rows
  const next = Math.min(MAX_DIV, Math.max(1, cur + delta))
  if (next === cur) return
  const mm = analyzeDivisionChange(board.value, axis, next)
  if (mm.edges.length === 0) {
    apply(s => setDivisionKeep(s, axis, next),
      axis === 'x' ? `竖向等分数 ${cur}→${next}` : `横向等分数 ${cur}→${next}`)
  } else {
    pendingMismatch.value = { mismatch: mm, newCount: next, state: board.value }
  }
}

function confirmMismatch(nextState: BoardState) {
  const p = pendingMismatch.value
  if (!p) return
  apply(() => nextState,
    `${p.mismatch.axis === 'x' ? '竖向' : '横向'}等分数改成 ${p.newCount}（处理对不齐的边）`)
  pendingMismatch.value = null
}

// ---------- 单位框宽度 ----------
const mode = ref<ResizeMode>('fixed')
const widthPresets: Frac[] = [
  frac(1, 2), frac(3, 5), frac(2, 3), frac(3, 4), frac(4, 5),
  ONE, frac(5, 4), frac(3, 2),
]

function setWidth(w: Frac) {
  if (eq(w, board.value.W)) return
  apply(s => resizeFrame(s, w, s.H, mode.value),
    `单位框宽度改为 ${fmt(reduce(w))}（${mode.value === 'fixed' ? '固定实际染色面积' : '按比例一起缩放'}）`)
}

function nudgeWidth(delta: Frac) {
  setWidth(add(board.value.W, delta))
}

const WIDTH_PICKER_Q = 24
function widthFromSlider(v: number) {
  setWidth(reduce(frac(v, WIDTH_PICKER_Q)))
}
const sliderValue = () => Math.round((board.value.W.n / board.value.W.d) * WIDTH_PICKER_Q)
</script>

<template>
  <section class="panel">
    <h2 class="panel__title">1 · 等分与选区</h2>

    <div class="grid2">
      <div class="ctl">
        <div class="ctl__head">
          <span>竖向等分数（列，蓝选）</span>
          <b>{{ board.cols }}</b>
        </div>
        <div class="stepper">
          <button class="btn" @click="changeDivision('x', -1)">−</button>
          <input type="range" min="1" :max="MAX_DIV" :value="board.cols"
                 @input="changeDivision('x', Number(($event.target as HTMLInputElement).value) - board.cols)" />
          <button class="btn" @click="changeDivision('x', 1)">＋</button>
        </div>
      </div>

      <div class="ctl">
        <div class="ctl__head">
          <span>横向等分数（行，橙选）</span>
          <b>{{ board.rows }}</b>
        </div>
        <div class="stepper">
          <button class="btn" @click="changeDivision('y', -1)">−</button>
          <input type="range" min="1" :max="MAX_DIV" :value="board.rows"
                 @input="changeDivision('y', Number(($event.target as HTMLInputElement).value) - board.rows)" />
          <button class="btn" @click="changeDivision('y', 1)">＋</button>
        </div>
      </div>
    </div>

    <p class="hint">提示：直接在板面顶部/左侧表头拖动，可以选连续的几格；再点同一段可取消。</p>

    <h2 class="panel__title panel__title--gap">2 · 单位框宽窄</h2>
    <div class="mode-switch" role="group">
      <button class="btn" :class="{ 'btn--active': mode === 'fixed' }"
              @click="mode = 'fixed'">固定实际染色面积（片不动，可能裁边）</button>
      <button class="btn" :class="{ 'btn--active': mode === 'scale' }"
              @click="mode = 'scale'">按比例一起缩放（占比不变）</button>
    </div>

    <div class="ctl">
      <div class="ctl__head">
        <span>单位框宽度（物理尺寸）</span>
        <b><FracText :value="board.W" /></b>
      </div>
      <input type="range" :min="6" :max="36" :value="sliderValue()"
             @input="widthFromSlider(Number(($event.target as HTMLInputElement).value))" />
      <div class="stepper stepper--small">
        <button class="btn" @click="nudgeWidth(frac(-1, 24))">−1/24</button>
        <button class="btn" @click="nudgeWidth(frac(1, 24))">＋1/24</button>
      </div>
      <div class="presets">
        <button v-for="w in widthPresets" :key="fmt(w)" class="chip"
                :class="{ 'chip--on': eq(w, board.W) }" @click="setWidth(w)">
          <FracText :value="w" />
        </button>
      </div>
    </div>
    <p class="hint">
      固定面积模式下，超出新框的染色部分在框外用红色斜线画出，右侧读数会同时给出
      「框内面积 / 被裁面积 / 占新框比例」。
    </p>

    <MismatchDialog v-if="pendingMismatch"
      :state="pendingMismatch.state"
      :mismatch="pendingMismatch.mismatch"
      :new-count="pendingMismatch.newCount"
      @confirm="confirmMismatch"
      @cancel="pendingMismatch = null" />
  </section>
</template>

<style scoped>
.panel {
  background: #fff; border: 1px solid #e9ecef; border-radius: 12px;
  padding: 16px; display: flex; flex-direction: column; gap: 10px;
}
.panel__title {
  font-size: 15px; margin: 0; color: #343a40;
}
.panel__title--gap { margin-top: 8px; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.ctl { display: flex; flex-direction: column; gap: 6px; }
.ctl__head {
  display: flex; justify-content: space-between; align-items: baseline;
  font-size: 13px; color: #495057;
}
.ctl__head b { font-size: 16px; color: #212529; }
.stepper { display: flex; align-items: center; gap: 8px; }
.stepper input[type=range] { flex: 1; }
.stepper--small { justify-content: flex-start; }
.mode-switch { display: flex; gap: 8px; flex-wrap: wrap; }
.presets { display: flex; flex-wrap: wrap; gap: 6px; }
.chip {
  border: 1px solid #ced4da; background: #f8f9fa; border-radius: 999px;
  padding: 3px 10px; cursor: pointer; font-size: 13px;
}
.chip--on { background: #3876d9; border-color: #3876d9; color: #fff; }
.hint { font-size: 12px; color: #868e96; margin: 2px 0 0; line-height: 1.5; }
</style>

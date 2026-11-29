<script setup lang="ts">
import { computed } from 'vue'
import {
  clipBandToFrame, bandWidth, computeMetrics,
} from '../lib/board'
import { ZERO, eq } from '../lib/frac'
import { currentBoard, currentSlot } from '../lib/store'
import FracText from './FracText.vue'

const board = currentBoard
const slot = currentSlot
const metrics = computed(() => computeMetrics(board.value))

const vInside = computed(() => clipBandToFrame(board.value.vBand, board.value.W))
const hInside = computed(() => clipBandToFrame(board.value.hBand, board.value.H))
const vOrigWidth = computed(() => board.value.vBand ? bandWidth(board.value.vBand) : ZERO)
const hOrigWidth = computed(() => board.value.hBand ? bandWidth(board.value.hBand) : ZERO)
const clipped = computed(() => !eq(metrics.value.vCut, ZERO))
</script>

<template>
  <section class="panel">
    <h2 class="panel__title">面积读数（精确分数）</h2>

    <div v-if="slot.answersHidden" class="hidden-box">
      结果已收起：学生先自己写答案，老师点右上角「显示答案」再核对。
    </div>

    <template v-else>
      <table class="readout">
        <thead>
          <tr><th>选区</th><th>框内宽度</th><th>框内面积</th><th>占整块比例</th></tr>
        </thead>
        <tbody>
          <tr v-if="board.vBand" class="row-blue">
            <td>蓝（竖选）</td>
            <td><FracText :value="vInside ? bandWidth(vInside) : ZERO" /></td>
            <td><FracText :value="metrics.vArea ?? ZERO" /></td>
            <td><FracText :value="metrics.vFrac ?? ZERO" /></td>
          </tr>
          <tr v-if="board.hBand" class="row-orange">
            <td>橙（横选）</td>
            <td><FracText :value="hInside ? bandWidth(hInside) : ZERO" /></td>
            <td><FracText :value="metrics.hArea ?? ZERO" /></td>
            <td><FracText :value="metrics.hFrac ?? ZERO" /></td>
          </tr>
          <tr v-if="metrics.overlapArea" class="row-purple">
            <td>交叠（紫）</td>
            <td>—</td>
            <td><FracText :value="metrics.overlapArea" /></td>
            <td><FracText :value="metrics.overlapFrac ?? ZERO" /></td>
          </tr>
        </tbody>
      </table>

      <div v-if="clipped" class="clip-note">
        <div class="clip-note__title">单位框变窄后（固定实际染色面积）</div>
        <ul>
          <li>蓝选原来物理宽 <b><FracText :value="vOrigWidth" /></b>，
            框内只剩 <b><FracText :value="vInside ? bandWidth(vInside) : ZERO" /></b>，
            被裁掉 <b class="bad"><FracText :value="metrics.vCut" /></b></li>
          <li>同一片染色，占旧框是 <b><FracText :value="vOrigWidth" /></b>，
            占新框变成 <b><FracText :value="metrics.vFrac ?? ZERO" /></b> —— 面积没变，比例变了</li>
        </ul>
      </div>

      <p v-if="!board.vBand && !board.hBand" class="hint">
        还没有选区：在板面表头拖动，或用范例载入。
      </p>
      <p class="hint">
        所有数都是整数比精确值；像 <b>1/3</b> 与 <b>2/5</b> 不会因为小数近似而显示成一样。
      </p>
    </template>
  </section>
</template>

<style scoped>
.panel {
  background: #fff; border: 1px solid #e9ecef; border-radius: 12px; padding: 16px;
}
.panel__title { font-size: 15px; margin: 0 0 10px; color: #343a40; }
.readout { width: 100%; border-collapse: collapse; font-size: 14px; }
.readout th, .readout td {
  border: 1px solid #dee2e6; padding: 7px 9px; text-align: center;
}
.readout th { background: #f1f3f5; }
.row-blue td:first-child { color: #1f57b5; font-weight: 700; }
.row-orange td:first-child { color: #c26a12; font-weight: 700; }
.row-purple td:first-child { color: #5d368c; font-weight: 700; }
.clip-note {
  margin-top: 12px; background: #fff5f5; border: 1px solid #ffc9c9;
  border-radius: 10px; padding: 10px 14px; font-size: 13px; color: #495057;
}
.clip-note__title { font-weight: 700; color: #c92a2a; margin-bottom: 6px; }
.clip-note ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 5px; }
.bad { color: #e03131; }
.hidden-box {
  background: #f1f3f5; border-radius: 10px; padding: 18px; text-align: center;
  color: #868e96; font-size: 14px;
}
.hint { font-size: 12px; color: #868e96; margin: 10px 0 0; line-height: 1.6; }
</style>

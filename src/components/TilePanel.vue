<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  makeTile, flipTile, unionArea, tileOverlapWithBand, computeMetrics,
} from '../lib/board'
import { Frac, ZERO, ONE, frac, eq, sub, fmt } from '../lib/frac'
import { apply, currentBoard, currentSlot } from '../lib/store'
import FracText from './FracText.vue'

const board = currentBoard
const slot = currentSlot

// 小片规格：正方形单位分数 + 长方形条
const squareSizes: Frac[] = [frac(1,2), frac(1,3), frac(1,4), frac(1,5), frac(1,6), frac(1,8)]
const stripSizes: Array<{ w: Frac; h: Frac; label: string }> = [
  { w: ONE, h: frac(1,2), label: '1×1/2' },
  { w: ONE, h: frac(1,3), label: '1×1/3' },
  { w: frac(1,2), h: ONE, label: '1/2×1' },
]

const tileW = ref<Frac>(frac(1, 4))
const tileH = ref<Frac>(frac(1, 4))

/** 新小片叠放在框内左上，自动错开一点 */
function spawnTile(w: Frac, h: Frac) {
  const n = board.value.tiles.length
  const shift = frac(Math.min(n, 6), 12)
  apply(s => ({
    ...s,
    tiles: [...s.tiles, makeTile(w, h, shift, shift)],
  }), `加入透明小片 ${fmt(w)}×${fmt(h)}`)
}

function flip(id: string) {
  apply(s => ({
    ...s,
    tiles: s.tiles.map(t => (t.id === id ? flipTile(t) : t)),
  }), '翻转小片（宽高互换，中心不动）')
}

function remove(id: string) {
  apply(s => ({ ...s, tiles: s.tiles.filter(t => t.id !== id) }), '删除小片')
}

const union = computed(() => unionArea(board.value.tiles, { W: board.value.W, H: board.value.H }))
const hasOutside = computed(() => !eq(union.value.outside, ZERO))
const metrics = computed(() => computeMetrics(board.value))

// 与蓝选/橙选/交叠的框内面积比对
const compareV = computed(() => {
  const cover = tileOverlapWithBand(board.value.tiles, board.value.vBand, 'x',
    { W: board.value.W, H: board.value.H })
  const target = metrics.value.vArea
  return target ? { cover, target, equal: eq(cover, target) } : null
})
</script>

<template>
  <section class="panel">
    <h2 class="panel__title">透明小片验证（重叠不重复计数）</h2>

    <div class="block">
      <div class="block__label">加一样大的正方形小片：</div>
      <div class="presets">
        <button v-for="q in squareSizes" :key="fmt(q)" class="chip"
                @click="spawnTile(q, q)">边长 <FracText :value="q" /></button>
      </div>
    </div>

    <div class="block">
      <div class="block__label">长方形条：</div>
      <div class="presets">
        <button v-for="s in stripSizes" :key="s.label" class="chip"
                @click="spawnTile(s.w, s.h)">{{ s.label }}</button>
      </div>
    </div>

    <div class="block">
      <div class="block__label">自定义（宽 × 高）：</div>
      <div class="custom">
        <select v-model.number="tileW.n">
          <option v-for="n in 8" :key="n" :value="n">{{ n }}</option>
        </select>
        <span>/</span>
        <select v-model.number="tileW.d">
          <option v-for="d in 12" :key="d" :value="d">{{ d }}</option>
        </select>
        <span>×</span>
        <select v-model.number="tileH.n">
          <option v-for="n in 8" :key="n" :value="n">{{ n }}</option>
        </select>
        <span>/</span>
        <select v-model.number="tileH.d">
          <option v-for="d in 12" :key="d" :value="d">{{ d }}</option>
        </select>
        <button class="btn btn--primary" @click="spawnTile(tileW, tileH)">加入</button>
      </div>
    </div>

    <div v-if="board.tiles.length" class="tile-list">
      <div v-for="(t, i) in board.tiles" :key="t.id" class="tile-row">
        <span class="tile-row__name">小片 {{ i + 1 }}</span>
        <span class="tile-row__size">
          <FracText :value="sub(t.x1, t.x0)" /> ×
          <FracText :value="sub(t.y1, t.y0)" />
          <em v-if="t.flipped" class="flipped">已翻转</em>
        </span>
        <span class="tile-row__btns">
          <button class="btn btn--mini" @click="flip(t.id)">翻转</button>
          <button class="btn btn--mini" @click="remove(t.id)">删除</button>
        </span>
      </div>
    </div>

    <div v-if="board.tiles.length && !slot.answersHidden" class="results">
      <div class="result-line">
        小片并集总面积（重叠只算一次）：<b><FracText :value="union.total" /></b>
      </div>
      <div class="result-line">
        单位框内：<b><FracText :value="union.inside" /></b>；
        框外：<b :class="{ bad: hasOutside }"><FracText :value="union.outside" /></b>
      </div>
      <div v-if="hasOutside" class="outside-note">
        ⚠ 有 <FracText :value="union.outside" /> 面积移到了单位框外（图上红色斜线），
        框外部分单独计，不混进框内读数。
      </div>
      <div v-if="compareV" class="result-line compare"
           :class="compareV.equal ? 'compare--ok' : 'compare--no'">
        小片盖住蓝选 <FracText :value="compareV.cover" />，
        蓝选框内面积 <FracText :value="compareV.target" />：
        <b>{{ compareV.equal ? '正好相等 ✓ 面积相同' : '还不相等，继续平移小片试试' }}</b>
      </div>
    </div>
    <p v-if="slot.answersHidden && board.tiles.length" class="hint">
      小片已在板上，验证结果随答案一起收起。
    </p>
    <p class="hint">
      在板面上直接拖动小片（默认按 1/60 细网格吸附，按住 Shift 可自由移动）；
      「翻转」把小片绕中心转 90°，宽高互换。
    </p>
  </section>
</template>

<style scoped>
.panel {
  background: #fff; border: 1px solid #e9ecef; border-radius: 12px; padding: 16px;
  display: flex; flex-direction: column; gap: 12px;
}
.panel__title { font-size: 15px; margin: 0; color: #343a40; }
.block__label { font-size: 13px; color: #495057; margin-bottom: 6px; }
.presets { display: flex; flex-wrap: wrap; gap: 6px; }
.chip {
  border: 1px solid #ced4da; background: #f8f9fa; border-radius: 999px;
  padding: 3px 10px; cursor: pointer; font-size: 13px;
}
.chip:hover { border-color: #3876d9; }
.custom { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.custom select { padding: 4px 6px; border: 1px solid #ced4da; border-radius: 8px; }
.tile-list { display: flex; flex-direction: column; gap: 6px; }
.tile-row {
  display: flex; align-items: center; gap: 10px;
  background: #f8f9fa; border-radius: 8px; padding: 6px 10px; font-size: 13px;
}
.tile-row__name { font-weight: 700; color: #1d7a47; min-width: 56px; }
.tile-row__size { flex: 1; }
.flipped { color: #7048e8; font-style: normal; margin-left: 6px; font-size: 12px; }
.results { display: flex; flex-direction: column; gap: 7px; font-size: 14px; }
.result-line b { font-family: ui-serif, 'Songti SC', serif; }
.bad { color: #e03131; }
.outside-note {
  background: #fff5f5; border: 1px solid #ffc9c9; color: #c92a2a;
  border-radius: 8px; padding: 8px 12px; font-size: 13px;
}
.compare { padding: 8px 12px; border-radius: 8px; }
.compare--ok { background: #ebfbee; color: #2b8a3e; }
.compare--no { background: #fff9db; color: #e67700; }
.hint { font-size: 12px; color: #868e96; margin: 0; line-height: 1.6; }
</style>

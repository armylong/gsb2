<script setup lang="ts">
// 打样纸：固定宽高，可改裁切起点；预览层可单开缝线，下载只含被选范围的独立图
import { computed } from 'vue'
import { useEditor } from '../store'
import { tilePathD } from '../render'
import { tilesForRect } from '../geometry'
import { UNIT_SIZE } from '../presets'
import { downloadProof } from '../exportProof'

const ed = useEditor()
const S = UNIT_SIZE

const proofTiles = computed(() =>
  tilesForRect(
    ed.repeat,
    ed.proof.originX - 1,
    ed.proof.originY - 1,
    ed.proof.originX + ed.proof.width + 1,
    ed.proof.originY + ed.proof.height + 1,
  ),
)

const seamXs = computed(() => [...new Set(proofTiles.value.map((t) => Math.min(t.x, t.x + t.sx * S)))])
const seamYs = computed(() => [...new Set(proofTiles.value.map((t) => Math.min(t.y, t.y + t.sy * S)))])

const clampOrigin = (v: 'originX' | 'originY', e: Event) => {
  const n = Number((e.target as HTMLInputElement).value)
  ed.proof[v] = Number.isFinite(n) ? n : 0
}
</script>

<template>
  <div class="proof">
    <div class="proof-controls">
      <label>固定宽 <input type="number" min="80" step="20" v-model.number="ed.proof.width" /></label>
      <label>固定高 <input type="number" min="80" step="20" v-model.number="ed.proof.height" /></label>
      <label>裁切起点 X <input type="number" step="10" :value="ed.proof.originX" @change="clampOrigin('originX', $event)" /></label>
      <label>裁切起点 Y <input type="number" step="10" :value="ed.proof.originY" @change="clampOrigin('originY', $event)" /></label>
      <label class="check">
        <input type="checkbox" v-model="ed.proof.showSeams" /> 预览层单开缝线
      </label>
      <button class="dl" @click="downloadProof(ed.unit, ed.repeat, ed.proof)">下载独立 PNG（仅被选范围）</button>
    </div>

    <div class="paper-frame">
      <svg class="paper" :viewBox="`${ed.proof.originX} ${ed.proof.originY} ${ed.proof.width} ${ed.proof.height}`" :style="{ aspectRatio: `${ed.proof.width} / ${ed.proof.height}` }">
        <rect :x="ed.proof.originX" :y="ed.proof.originY" :width="ed.proof.width" :height="ed.proof.height" fill="#fff" />

        <g>
          <g v-for="t in proofTiles" :key="t.col + ',' + t.row">
            <path
              v-for="sh in ed.unit.shapes"
              :key="sh.id + t.col + ',' + t.row"
              :d="tilePathD(sh, t)"
              :fill="sh.fill ?? 'none'"
              :stroke="sh.stroke"
              :stroke-width="sh.strokeWidth"
              stroke-linejoin="round"
              stroke-linecap="round"
            />
          </g>
        </g>

        <!-- 缝线仅为预览参照，导出图不含 -->
        <g v-if="ed.proof.showSeams" stroke="#8a6d3b" stroke-width="1" stroke-dasharray="6 5" opacity="0.9" pointer-events="none">
          <line v-for="(x, i) in seamXs" :key="'px' + i" :x1="x" :y1="ed.proof.originY" :x2="x" :y2="ed.proof.originY + ed.proof.height" />
          <line v-for="(y, i) in seamYs" :key="'py' + i" :x1="ed.proof.originX" :y1="y" :x2="ed.proof.originX + ed.proof.width" :y2="y" />
        </g>

        <rect
          :x="ed.proof.originX"
          :y="ed.proof.originY"
          :width="ed.proof.width"
          :height="ed.proof.height"
          fill="none"
          stroke="#1f5fa8"
          stroke-width="2"
          pointer-events="none"
        />
      </svg>
    </div>
    <p class="note">白框外即被裁掉的部分；缝线与蓝框只在预览中，下载图是白底、仅被选范围的独立文件。</p>
  </div>
</template>

<style scoped>
.proof {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.proof-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  font-size: 13px;
}
.proof-controls label {
  display: flex;
  gap: 4px;
  align-items: center;
}
.proof-controls input[type='number'] {
  width: 76px;
  padding: 3px 5px;
}
.proof-controls .check {
  color: #6b5d44;
}
.dl {
  padding: 5px 12px;
  background: #1f5fa8;
  color: #fff;
  border: none;
  border-radius: 5px;
  cursor: pointer;
}
.dl:hover {
  background: #174a82;
}
.paper-frame {
  border: 1px solid #d8d2c4;
  border-radius: 6px;
  padding: 8px;
  background: #f3f0e8;
}
.paper {
  width: 100%;
  height: auto;
  display: block;
  background: #fff;
}
.note {
  margin: 0;
  font-size: 12px;
  color: #7a7264;
}
</style>

<script setup lang="ts">
// 可旋转立体预览：挂载 VoxelRenderer，把当前展示方案、点格射线、方案差异送入渲染器
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { VoxelRenderer, type CameraPreset } from '../three/voxelRenderer'
import { state } from '../state/store'
import { useActiveArrangement } from '../state/active'
import { probeLine } from '../domain/views'

const canvasRef = ref<HTMLCanvasElement | null>(null)
let renderer: VoxelRenderer | null = null
const viewPreset = ref<CameraPreset | 'custom'>('iso')

const { heights, solutionView, solutionLabel, diffKeySet } = useActiveArrangement()

const probe = computed(() => (state.probe ? probeLine(state.probe, heights.value) : null))

function syncRenderer(): void {
  if (!renderer) return
  renderer.setHeights(heights.value)
  const p = probe.value
  renderer.setHighlight(p ? { tiles: p.tiles, cubes: p.cubes } : null)
  renderer.setDiffTiles(solutionView.value && state.solve?.pair ? state.solve.diffTiles : [])
}

onMounted(() => {
  if (!canvasRef.value) return
  renderer = new VoxelRenderer(canvasRef.value)
  renderer.onUserOrbit = () => {
    viewPreset.value = 'custom'
  }
  syncRenderer()
})

watch([heights, probe, solutionView, () => state.solve, diffKeySet], syncRenderer, { deep: true })

function chooseView(p: CameraPreset): void {
  viewPreset.value = p
  renderer?.setView(p)
}

onBeforeUnmount(() => {
  renderer?.dispose()
  renderer = null
})
</script>

<template>
  <section class="card preview-card">
    <header class="pv-head">
      <div class="pv-title">
        <h2>立体预览</h2>
        <span class="pv-sub">拖动旋转 · 滚轮缩放 · 双击复位</span>
      </div>
      <div class="seg seg-sm view-buttons" role="group" aria-label="预设视角">
        <button type="button" :class="{ active: viewPreset === 'iso' }" @click="chooseView('iso')">立体</button>
        <button type="button" :class="{ active: viewPreset === 'front' }" @click="chooseView('front')">正面</button>
        <button type="button" :class="{ active: viewPreset === 'side' }" @click="chooseView('side')">右侧</button>
        <button type="button" :class="{ active: viewPreset === 'top' }" @click="chooseView('top')">俯视</button>
      </div>
    </header>

    <div class="pv-canvas-wrap">
      <canvas ref="canvasRef" class="pv-canvas" aria-label="可旋转的积木台三维预览"></canvas>

      <div v-if="solutionView" class="pv-banner">
        正在查看求解结果 <strong>{{ solutionLabel }}</strong>（只读）· 三张影子与目标逐格一致
      </div>

      <div class="pv-legend">
        <span><i class="lg-dot lg-amber"></i>点格投影位</span>
        <span v-if="solutionView"><i class="lg-dot lg-magenta"></i>两方案不同位置</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.preview-card {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pv-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.pv-title h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 800;
  color: #0f172a;
}
.pv-sub {
  font-size: 11.5px;
  color: #94a3b8;
}
.pv-canvas-wrap {
  position: relative;
  height: 400px;
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
}
.pv-canvas {
  width: 100%;
  height: 100%;
  display: block;
  touch-action: none;
}
.pv-banner {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  background: rgba(67, 56, 202, 0.92);
  color: #fff;
  font-size: 12.5px;
  font-weight: 600;
  padding: 7px 14px;
  border-radius: 999px;
  box-shadow: 0 6px 18px rgba(49, 46, 129, 0.35);
  white-space: nowrap;
  max-width: calc(100% - 24px);
  overflow: hidden;
  text-overflow: ellipsis;
}
.pv-legend {
  position: absolute;
  left: 10px;
  bottom: 10px;
  display: flex;
  gap: 12px;
  background: rgba(255, 255, 255, 0.88);
  backdrop-filter: blur(4px);
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 6px 10px;
  font-size: 11.5px;
  color: #475569;
  font-weight: 600;
}
.lg-dot {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 3px;
  margin-right: 5px;
  vertical-align: -1px;
}
.lg-amber { background: #f59e0b; }
.lg-magenta { background: #d946ef; }
@media (max-width: 560px) {
  .pv-canvas-wrap { height: 320px; }
  .pv-banner { white-space: normal; text-align: center; border-radius: 12px; }
}
</style>

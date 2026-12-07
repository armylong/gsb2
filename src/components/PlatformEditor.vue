<script setup lang="ts">
// 台面编辑器：俯视 4x4，每格显示叠高；点击 +1、右键 -1（高度模型保证不会空中加块）。
// 查看求解方案时为只读；点格定位的投影线会在台面上描出对应格子。
import { computed, ref } from 'vue'
import { actions, state } from '../state/store'
import { useActiveArrangement } from '../state/active'
import { probeLine } from '../domain/views'

const { heights, solutionView, diffKeySet } = useActiveArrangement()
const tool = ref<'add' | 'remove'>('add')
const blockPips = [1, 2, 3, 4]

const probeTileKeys = computed(() => {
  if (!state.probe) return new Set<string>()
  const line = probeLine(state.probe, heights.value)
  return new Set(line.tiles.map((t) => `${t.x},${t.z}`))
})

const totalBlocks = computed(() => heights.value.reduce((sum, row) => sum + row.reduce((a, b) => a + b, 0), 0))

function tileClass(x: number, z: number): Record<string, boolean> {
  const key = `${x},${z}`
  return {
    'pe-tile': true,
    'pe-readonly': solutionView.value,
    'pe-probe': probeTileKeys.value.has(key),
    'pe-diff': diffKeySet.value.has(key),
    'tool-remove': tool.value === 'remove' && !solutionView.value,
  }
}

function onTileClick(x: number, z: number): void {
  if (solutionView.value) return
  actions.addBlock(x, z, tool.value === 'add' ? 1 : -1)
}

function onTileContext(x: number, z: number): void {
  if (solutionView.value) return
  actions.addBlock(x, z, -1)
}
</script>

<template>
  <section class="card editor-card">
    <header class="pe-head">
      <div>
        <h2>积木台编辑</h2>
        <p class="pe-sub">最多 4×4 格、每格最多 4 块 · 共 {{ totalBlocks }} 块 · 点击加块，右键减块</p>
      </div>
      <div class="seg seg-sm" role="group" aria-label="编辑工具">
        <button type="button" :class="{ active: tool === 'add' }" :disabled="solutionView" @click="tool = 'add'">＋ 加块</button>
        <button type="button" :class="{ active: tool === 'remove' }" :disabled="solutionView" @click="tool = 'remove'">－ 减块</button>
      </div>
    </header>

    <div class="pe-axis-note">
      <span>列 x：左 → 右（x=0…3）</span>
      <span>行 z：图上 = 后(z=0)，图下 = 前(z=3)</span>
    </div>

    <div class="pe-grid" :class="{ readonly: solutionView }">
      <span class="pe-corner">z＼x</span>
      <span v-for="x in 4" :key="`cx${x}`" class="pe-colhead">x={{ x - 1 }}</span>

      <template v-for="z in 4" :key="`z${z}`">
        <span class="pe-rowhead">{{ z === 0 ? '后 z=0' : z === 3 ? '前 z=3' : `z=${z}` }}</span>
        <button
          v-for="x in 4"
          :key="`t-${x}-${z}`"
          type="button"
          class="pe-tile"
          :class="tileClass(x - 1, z - 1)"
          :aria-label="`台面格 x=${x - 1}, z=${z - 1}，当前 ${heights[x - 1][z - 1]} 块`"
          :title="`x=${x - 1}, z=${z - 1}：${heights[x - 1][z - 1]} 块（点击${tool === 'add' ? '加' : '减'}一块，右键减一块）`"
          @click="onTileClick(x - 1, z - 1)"
          @contextmenu.prevent="onTileContext(x - 1, z - 1)"
        >
          <span class="pe-stack" aria-hidden="true">
            <span
              v-for="pip in blockPips"
              :key="pip"
              class="pe-pip"
              :class="{ on: pip <= heights[x - 1][z - 1] }"
            ></span>
          </span>
          <span class="pe-h">{{ heights[x - 1][z - 1] }}</span>
          <span v-if="diffKeySet.has(`${x - 1},${z - 1}`)" class="pe-diff-badge" title="方案 A/B 高度不同">△</span>
          <span v-if="probeTileKeys.has(`${x - 1},${z - 1}`)" class="pe-probe-dot" aria-hidden="true"></span>
        </button>
      </template>
    </div>

    <div class="pe-actions">
      <button type="button" class="btn btn-ghost" :disabled="!state.canUndo || solutionView" @click="actions.undo()">↶ 撤销</button>
      <button type="button" class="btn btn-ghost" :disabled="!state.canRedo || solutionView" @click="actions.redo()">↷ 重做</button>
      <button type="button" class="btn btn-ghost btn-danger-text" :disabled="solutionView || totalBlocks === 0" @click="actions.clearHeights()">清空台面</button>
      <button type="button" class="btn btn-soft" @click="actions.useProjectionAsTarget()">用当前三视图填目标</button>
    </div>
    <p v-if="solutionView" class="pe-readonly-note">
      正在查看求解方案（只读）。在下方求解面板点“返回我的试摆”，或点“把方案载入我的台面”后继续编辑。
    </p>
  </section>
</template>

<style scoped>
.editor-card {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pe-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
  flex-wrap: wrap;
}
.pe-head h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 800;
  color: #0f172a;
}
.pe-sub {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: #94a3b8;
}
.pe-axis-note {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  font-size: 11px;
  color: #64748b;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  padding: 6px 10px;
}
.pe-grid {
  display: grid;
  grid-template-columns: 64px repeat(4, minmax(0, 1fr));
  gap: 6px;
}
.pe-corner,
.pe-colhead,
.pe-rowhead {
  font-size: 10.5px;
  color: #64748b;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
}
.pe-rowhead {
  justify-content: flex-end;
  padding-right: 4px;
  white-space: nowrap;
}
.pe-tile {
  position: relative;
  aspect-ratio: 1.15 / 1;
  border-radius: 12px;
  border: 1.5px solid #dbe3f0;
  background: linear-gradient(180deg, #ffffff, #f1f5f9);
  padding: 6px 8px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  cursor: pointer;
  transition: transform 0.12s ease, box-shadow 0.12s ease, border-color 0.12s ease;
  min-width: 0;
}
.pe-tile:hover {
  border-color: #818cf8;
  box-shadow: 0 5px 12px rgba(79, 70, 229, 0.18);
  transform: translateY(-1px);
}
.pe-tile:focus-visible {
  outline: 3px solid rgba(79, 70, 229, 0.55);
  outline-offset: 1px;
}
.pe-grid.readonly .pe-tile {
  cursor: default;
}
.pe-grid.readonly .pe-tile:hover {
  transform: none;
  box-shadow: none;
  border-color: #dbe3f0;
}
.pe-stack {
  display: flex;
  flex-direction: column-reverse;
  gap: 3px;
  height: 100%;
  justify-content: flex-start;
  width: 62%;
  max-width: 34px;
}
.pe-pip {
  flex: 1;
  min-height: 6px;
  border-radius: 4px;
  background: #e2e8f0;
  border: 1px solid #cbd5e1;
  transition: background 0.12s ease;
}
.pe-pip.on {
  background: linear-gradient(180deg, #818cf8, #4f46e5);
  border-color: #4338ca;
  box-shadow: inset 0 -2px 0 rgba(30, 27, 75, 0.25);
}
.pe-h {
  position: absolute;
  top: 3px;
  right: 6px;
  font-size: 11px;
  font-weight: 800;
  color: #475569;
  background: rgba(255, 255, 255, 0.85);
  border-radius: 6px;
  padding: 0 4px;
  line-height: 1.5;
}
.pe-diff-badge {
  position: absolute;
  top: 2px;
  left: 5px;
  font-size: 13px;
  font-weight: 900;
  color: #c026d3;
  text-shadow: 0 0 6px rgba(217, 70, 239, 0.6);
}
.pe-probe-dot {
  position: absolute;
  inset: -1.5px;
  border-radius: 12px;
  border: 3px solid #f59e0b;
  pointer-events: none;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.8);
}
.pe-tile.pe-probe {
  border-color: #f59e0b;
}
.pe-tile.pe-diff {
  border-color: #d946ef;
  box-shadow: 0 0 0 2px rgba(217, 70, 239, 0.35);
}
.pe-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.pe-readonly-note {
  margin: 0;
  font-size: 12px;
  color: #6d28d9;
  background: #f5f3ff;
  border: 1px solid #ddd6fe;
  border-radius: 8px;
  padding: 8px 10px;
}
</style>

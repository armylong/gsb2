<script setup lang="ts">
// 工具 / 预设 / 形状属性
import { useEditor } from '../store'
import { PRESETS } from '../presets'
import type { ToolId } from '../types'

const ed = useEditor()

const tools: { id: ToolId; name: string }[] = [
  { id: 'select', name: '选择/拖点' },
  { id: 'line', name: '折线笔画' },
  { id: 'block', name: '色块多边形' },
  { id: 'rect', name: '矩形色块' },
]
</script>

<template>
  <div class="toolbar">
    <div class="group">
      <span class="label">单元样例</span>
      <button v-for="p in PRESETS" :key="p.id" :title="p.desc" @click="ed.loadPreset(p.id)">
        {{ p.name }}
      </button>
    </div>

    <div class="group">
      <span class="label">工具</span>
      <button
        v-for="t in tools"
        :key="t.id"
        :class="{ active: ed.tool.value === t.id }"
        @click="ed.tool.value = t.id"
      >
        {{ t.name }}
      </button>
    </div>

    <div class="group">
      <span class="label">新笔画</span>
      <input type="color" v-model="ed.newShapeStroke.value" title="线条颜色" />
      <label>粗细 <input type="number" min="1" max="12" v-model.number="ed.newShapeWidth.value" class="w" /></label>
      <input type="color" v-model="ed.newShapeFill.value" title="新色块填充" />
    </div>

    <div class="group" v-if="ed.selectedShape.value">
      <span class="label">选中形状</span>
      <input type="color" v-model="ed.selectedShape.value.stroke" title="线条颜色" />
      <label>粗细 <input type="number" min="1" max="12" v-model.number="ed.selectedShape.value.strokeWidth" class="w" /></label>
      <input type="color" v-model="ed.selectedShape.value.fill" :disabled="!ed.selectedShape.value.closed" title="填充色（仅色块）" />
      <button class="danger" @click="ed.removeShape(ed.selectedShapeId.value!)">删除形状</button>
    </div>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  align-items: center;
  padding: 8px 12px;
  background: #fffdf7;
  border: 1px solid #e0dacd;
  border-radius: 8px;
  font-size: 13px;
}
.group {
  display: flex;
  gap: 6px;
  align-items: center;
}
.label {
  color: #8a8172;
  font-size: 12px;
}
button {
  padding: 4px 10px;
  border-radius: 5px;
  border: 1px solid #b9b0a0;
  background: #fff;
  cursor: pointer;
}
button.active {
  background: #2e6da4;
  border-color: #2e6da4;
  color: #fff;
}
button.danger {
  border-color: #d23f31;
  color: #d23f31;
}
.w {
  width: 52px;
  padding: 2px 4px;
}
input[type='color'] {
  width: 34px;
  height: 26px;
  padding: 0 2px;
  border: none;
  background: none;
  cursor: pointer;
}
input:disabled {
  opacity: 0.4;
}
</style>

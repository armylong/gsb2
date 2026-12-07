<script setup lang="ts">
import { computed } from 'vue'
import NumberField from './NumberField.vue'
import {
  board,
  commitHorizonY,
  commitVPX,
} from '../core/store'
import { GROUPS, type GroupId } from '../core/types'
import { round1 } from '../core/geometry'

const groups: GroupId[] = ['A', 'B']
const paperW = computed(() => board.doc.paper.w)

function vpStatus(g: GroupId): { text: string; tone: 'in' | 'out' } {
  const x = board.doc.vpX[g]
  if (x < 0) return { text: `画纸外 · 左侧 ${round1(-x)} 单位，画布边缘有箭头参照`, tone: 'out' }
  if (x > paperW.value)
    return { text: `画纸外 · 右侧 ${round1(x - paperW.value)} 单位，画布边缘有箭头参照`, tone: 'out' }
  return { text: '在画纸范围内，菱形标记可直接拖动', tone: 'in' }
}
</script>

<template>
  <section class="panel-card">
    <header class="panel-head">
      <h2>① 水平线与消失方向</h2>
      <p>先挪水平线、拖消失点，或直接输入坐标；两组方向可独立开关。</p>
    </header>

    <div class="control-row horizon-row">
      <NumberField
        label="水平线 Y"
        :model-value="board.doc.horizonY"
        :step="2"
        @commit="commitHorizonY"
      />
      <span class="drag-hint">也可在画布上直接拖动水平线</span>
    </div>

    <div
      v-for="g in groups"
      :key="g"
      class="group-card"
      :class="{ off: !board.groupOn[g] }"
      :style="{ '--gcolor': GROUPS[g].color }"
    >
      <div class="group-head">
        <span class="group-dot" :style="{ background: GROUPS[g].color }" />
        <div class="group-title">
          <strong>方向组 {{ g }}</strong>
          <small>{{ GROUPS[g].name.replace(/^方向组 [AB]（|）$/g, '') }}</small>
        </div>
        <button
          class="switch"
          :class="{ on: board.groupOn[g] }"
          role="switch"
          :aria-checked="board.groupOn[g]"
          :title="board.groupOn[g] ? '关闭该消失方向参照' : '开启该消失方向参照'"
          @click="board.groupOn[g] = !board.groupOn[g]"
        >
          <span class="knob" />
        </button>
      </div>

      <div class="coord-grid">
        <NumberField
          :label="`VP-${g} X`"
          :model-value="board.doc.vpX[g]"
          :step="10"
          @commit="(v: number) => commitVPX(g, v)"
        />
        <NumberField
          :label="`VP-${g} Y`"
          :model-value="board.doc.horizonY"
          :step="2"
          @commit="commitHorizonY"
        />
      </div>
      <p class="vp-status" :class="vpStatus(g).tone">
        <span class="status-dot" />{{ vpStatus(g).text }}
      </p>
      <p class="group-hint">{{ GROUPS[g].hint }}</p>
    </div>

    <label class="check-row">
      <input type="checkbox" v-model="board.showExtensions" />
      <span>显示各边的延长线与错点标记</span>
    </label>
  </section>
</template>

<style scoped>
.panel-card {
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 14px 16px 16px;
  margin-bottom: 14px;
}
.panel-head h2 {
  margin: 0 0 4px;
  font-size: 15px;
  color: #0f172a;
}
.panel-head p {
  margin: 0 0 12px;
  font-size: 12.5px;
  color: #64748b;
  line-height: 1.55;
}
.control-row {
  margin-bottom: 12px;
}
.horizon-row {
  background: #f8fafc;
  border: 1px solid #eef2f7;
  border-radius: 9px;
  padding: 10px 12px;
}
.drag-hint {
  display: block;
  margin-top: 6px;
  font-size: 11.5px;
  color: #94a3b8;
}
.group-card {
  border: 1px solid #e2e8f0;
  border-left: 4px solid var(--gcolor);
  border-radius: 10px;
  padding: 10px 12px 11px;
  margin-bottom: 10px;
  transition: opacity 0.18s;
}
.group-card.off {
  opacity: 0.55;
}
.group-head {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 9px;
}
.group-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  flex: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--gcolor) 18%, transparent);
}
.group-title {
  flex: 1;
  min-width: 0;
}
.group-title strong {
  display: block;
  font-size: 13.5px;
  color: #0f172a;
}
.group-title small {
  display: block;
  font-size: 11.5px;
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.switch {
  width: 40px;
  height: 22px;
  border-radius: 999px;
  border: none;
  background: #cbd5e1;
  position: relative;
  cursor: pointer;
  transition: background 0.18s;
  flex: none;
  padding: 0;
}
.switch.on {
  background: var(--gcolor);
}
.switch .knob {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.3);
  transition: transform 0.18s;
}
.switch.on .knob {
  transform: translateX(18px);
}
.coord-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-bottom: 8px;
}
.vp-status {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0 0 6px;
  font-size: 11.5px;
  line-height: 1.5;
}
.vp-status.in {
  color: #15803d;
}
.vp-status.out {
  color: #b45309;
}
.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  margin-top: 5px;
  flex: none;
  background: currentColor;
}
.group-hint {
  margin: 0;
  font-size: 11.5px;
  color: #94a3b8;
  line-height: 1.5;
}
.check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: #475569;
  cursor: pointer;
  padding: 4px 2px;
}
.check-row input {
  accent-color: #2563eb;
  width: 15px;
  height: 15px;
}
</style>

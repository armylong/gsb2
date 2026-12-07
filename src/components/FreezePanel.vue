<script setup lang="ts">
import { computed } from 'vue'
import BoxScene from './BoxScene.vue'
import { BOX_PRESETS, computeScene, EDGE_NAMES } from '../physics/geometry'
import { lab, actions, type FrozenPose } from '../store/lab'

const slots: Array<'A' | 'B'> = ['A', 'B']

function presetOf(f: FrozenPose | null) {
  return BOX_PRESETS.find((p) => p.id === f?.presetId) ?? BOX_PRESETS[0]
}

const frozenScenes = computed(() => ({
  A: lab.freezes.A ? computeScene(presetOf(lab.freezes.A), lab.freezes.A.theta, lab.freezes.A.V, lab.freezes.A.mode) : null,
  B: lab.freezes.B ? computeScene(presetOf(lab.freezes.B), lab.freezes.B.theta, lab.freezes.B.V, lab.freezes.B.mode) : null,
}))

function sideReading(slot: 'A' | 'B', edge: 'left' | 'right'): string {
  const sc = frozenScenes.value[slot]
  const row = sc?.edgeRows.find((r) => r.edge === edge)
  const r = row?.hits[0]?.readings.find((x) => x.edge === edge)
  return r ? `${r.alongCm.toFixed(2)} cm` : '无交点'
}

const diffText = computed(() => {
  const a = lab.freezes.A
  const b = lab.freezes.B
  if (!a || !b) return ''
  const dv = a.V - b.V
  const dtheta = a.theta - b.theta
  return `两姿态对比：倾角差 ${dtheta >= 0 ? '+' : ''}${dtheta.toFixed(1)}°；同一份水在两姿态下的几何水量差 ΔV = ${dv >= 0 ? '+' : ''}${dv.toFixed(1)} mL${
    a.mode === 'sealed' && b.mode === 'sealed' ? '（密闭守恒，ΔV 应≈0）' : '（开口经历溢流后水量可以不同）'
  }。两张小图的刻度都随各自盒子一起转动。`
})
</script>

<template>
  <section class="card freeze-panel" aria-label="冻结姿态对比">
    <div class="card-head">
      <h2 class="card-title"><span class="idx">4</span>冻结两个姿态对比同一份水</h2>
    </div>

    <div class="demo-controls" style="margin-bottom: 12px">
      <button class="btn btn-outline btn-sm" @click="actions.freezeSlot('A')">📌 冻结当前姿态 → A</button>
      <button class="btn btn-outline btn-sm" @click="actions.freezeSlot('B')">📌 冻结当前姿态 → B</button>
      <span class="card-hint">冻结内容含角度、模式、水量与累计流失</span>
    </div>

    <div class="freeze-grid">
      <div v-for="id in slots" :key="id" class="freeze-slot" :class="{ filled: !!lab.freezes[id] }">
        <div class="fs-head">
          <span class="fs-name">姿态 {{ id }}
            <span v-if="lab.freezes[id]" class="card-hint" style="margin-left: 6px">
              {{ presetOf(lab.freezes[id]).name }} · {{ lab.freezes[id]!.mode === 'sealed' ? '密闭' : '开口' }}
            </span>
          </span>
          <span v-if="lab.freezes[id]" style="display: inline-flex; gap: 4px">
            <button class="btn btn-ghost btn-sm" title="把该姿态载入主视图" @click="actions.restoreFreeze(id)">载入</button>
            <button class="icon-btn" style="width: 24px; height: 24px; font-size: 14px" title="清除" @click="actions.clearFreeze(id)">✕</button>
          </span>
        </div>

        <template v-if="lab.freezes[id]">
          <div class="fs-thumb">
            <BoxScene
              :preset="presetOf(lab.freezes[id])"
              :theta="lab.freezes[id]!.theta"
              :V="lab.freezes[id]!.V"
              :mode="lab.freezes[id]!.mode"
              compact
              :interactive="false"
            />
          </div>
          <div class="fs-stats">
            <div class="row"><span>倾角</span><b class="num">{{ lab.freezes[id]!.theta.toFixed(1) }}°</b></div>
            <div class="row"><span>盒内体积</span><b class="num">{{ lab.freezes[id]!.V.toFixed(1) }} mL</b></div>
            <div class="row"><span>累计流失</span><b class="num" style="color: #b45309">{{ lab.freezes[id]!.lost.toFixed(1) }} mL</b></div>
            <div class="row"><span>{{ EDGE_NAMES.left }}读数</span><b class="num">{{ sideReading(id, 'left') }}</b></div>
            <div class="row"><span>{{ EDGE_NAMES.right }}读数</span><b class="num">{{ sideReading(id, 'right') }}</b></div>
            <div class="row" v-if="frozenScenes[id]!.topology.cornerIds.length">
              <span>角点状态</span><b style="color: #b45309">{{ frozenScenes[id]!.topology.cornerIds.join('、') }}</b>
            </div>
            <div class="row" v-if="frozenScenes[id]!.topology.missingEdges.length">
              <span>液面离开</span><b>{{ frozenScenes[id]!.topology.missingEdges.map((e) => EDGE_NAMES[e]).join('、') }}</b>
            </div>
          </div>
        </template>
        <div v-else class="fs-empty">
          <div>
            <div style="font-size: 26px; margin-bottom: 6px">📸</div>
            转动盒子到想比较的姿态，<br />点击上方「冻结当前姿态 → {{ id }}」
          </div>
        </div>
      </div>
    </div>

    <div v-if="diffText" class="freeze-diff">{{ diffText }}</div>
  </section>
</template>

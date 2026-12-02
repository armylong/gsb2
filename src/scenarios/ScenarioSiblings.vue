<script setup lang="ts">
import { computed } from 'vue'
import type { CheckTask, LayerMeta } from '../lab/types'
import { useScenario } from '../lab/useScenario'
import ElementPicker from '../components/ElementPicker.vue'
import ChainList from '../components/ChainList.vue'
import StyleControls from '../components/StyleControls.vue'
import ProbeStrip from '../components/ProbeStrip.vue'
import CheckTaskCard from '../components/CheckTask.vue'
import ChangeLog from '../components/ChangeLog.vue'

const noTransform = () => ({ enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 })

const METAS: LayerMeta[] = [
  {
    id: 'layer-a',
    name: '同层元素 A',
    role: 'DOM 顺序在前 · 默认 relative + z-index:auto',
    accent: 'indigo',
    defaultStyle: { zIndex: 'auto', position: 'relative', opacity: 1, transform: noTransform(), overflow: 'visible' },
  },
  {
    id: 'layer-b',
    name: '同层元素 B',
    role: '与 A 同上下文、同 z-index(auto) · DOM 顺序在后',
    accent: 'amber',
    defaultStyle: { zIndex: 'auto', position: 'relative', opacity: 1, transform: noTransform(), overflow: 'visible' },
  },
]

const {
  stageRef, styles, selectedId, chain, logs, hover, check,
  onPointerMove, onPointerLeave, select, patch, resetElement, resetAll, styleOf,
  selectedMeta, selectedStyle,
} = useScenario({ metas: METAS, defaultSelected: 'layer-b', anchor: 'sibling-point', expectTopId: 'layer-a' })

const currentMeta = computed(() => selectedMeta() ?? null)
const currentStyle = computed(() => selectedStyle())

const task: CheckTask = {
  title: '让 DOM 顺序靠前的 A 翻到前面',
  goal: 'A、B 是同一个层叠上下文里的同级元素，都是 relative + z-index:auto，于是按 DOM 顺序绘制：后面的 B 盖住 A。给 A 一个明确的 z-index（两步）即可翻转。',
  anchor: 'sibling-point',
  expectTopId: 'layer-a',
  passText: '检查点最前已是 A：A 变成 relative + z-index:2 后，在同一上下文里排序键高于 auto 的 B（auto 按普通定位层、DOM 顺序处理）。',
  failText: '检查点最前仍是 B：两者 z-index 都是 auto，谁在 DOM 后面谁赢；选中 A 并把 z-index 调成 2 试试。',
  steps: [
    {
      label: '选中同层元素 A（默认被 B 盖住的那块）',
      hint: '交叠区默认点到的是 B；请点 A 露出的区域（左上部分）、chips 或参照列表。',
      apply: () => select('layer-a'),
      done: () => selectedId.value === 'layer-a',
    },
    {
      label: '把 A 的 z-index 设为 2',
      hint: '右侧 z-index 输入 2。保持 position 为 relative —— z-index 这才生效。',
      apply: () => patch('layer-a', 'zIndex', 2),
      done: () => styles['layer-a'].zIndex === 2,
    },
  ],
}
</script>

<template>
  <section class="lab-card" id="scenario-siblings">
    <header class="lab-head">
      <div class="lab-title-row">
        <span class="lab-no">03</span>
        <div>
          <h2>两个同层元素互相挡住：z-index 相同就比 DOM 顺序</h2>
          <p class="desc">
            A 和 B 放在同一个网格单元里制造大面积交叠，两者都是 <code>position: relative</code> 且 <code>z-index: auto</code>——
            没有任何层叠数值分出高下，浏览器按 DOM 顺序绘制，<strong>写在后面的 B 盖在 A 上</strong>。给 A 一个 z-index，或调整定位，立刻能翻转。
          </p>
        </div>
      </div>
      <div class="lab-actions">
        <span class="head-pill" :class="check?.pass === true ? 'ok' : check?.pass === false ? 'bad' : ''">
          {{ check?.pass === true ? '检查通过：A 在最前' : check?.pass === false ? '当前：B 盖住 A' : '测量中…' }}
        </span>
        <button type="button" class="reset-btn" @click="resetAll">↺ 恢复本样例</button>
      </div>
    </header>

    <div class="lab-grid">
      <div class="stage-col">
        <div
          ref="stageRef"
          class="stage stage-siblings"
          data-tone="amber"
          @pointermove="onPointerMove"
          @pointerleave="onPointerLeave"
        >
          <div class="overlap-grid">
            <div
              class="demo-layer sib-layer layer-a"
              :class="{ 'is-selected': selectedId === 'layer-a' }"
              :style="styleOf('layer-a')"
              data-el-id="layer-a"
              @click.stop="select('layer-a')"
            >
              <span class="layer-badge" style="background: var(--accent-indigo)">layer-a · DOM 在前 · z:auto</span>
              <div class="sib-face a-face">
                <span class="big-letter">A</span>
                <h4>同层元素 A</h4>
                <p>我在 DOM 里写在前面。z-index 都是 auto 时，交叠处我输给后写的 B。</p>
                <span class="check-anchor" data-anchor="sibling-point" style="left: 62%; top: 56%"></span>
              </div>
            </div>

            <div
              class="demo-layer sib-layer layer-b"
              :class="{ 'is-selected': selectedId === 'layer-b' }"
              :style="styleOf('layer-b')"
              data-el-id="layer-b"
              @click.stop="select('layer-b')"
            >
              <span class="layer-badge" style="background: var(--accent-amber)">layer-b · DOM 在后 · z:auto</span>
              <div class="sib-face b-face">
                <span class="big-letter">B</span>
                <h4>同层元素 B</h4>
                <p>我写在后面，默认就画在 A 上面。给 A 一个正的 z-index 后，胜负会立刻翻转。</p>
              </div>
            </div>
          </div>

          <div v-if="hover" class="probe-marker" :style="{ left: hover.stageX + 'px', top: hover.stageY + 'px' }"></div>
        </div>
        <ProbeStrip :result="hover" :check="check" />
      </div>

      <aside class="inspector">
        <div class="inspector-block span-2">
          <p class="block-title">点选样例元素（交叠处默认命中最上层 B，可点露出区域选 A）</p>
          <ElementPicker :metas="METAS" :selected-id="selectedId" @select="select" />
        </div>
        <div class="inspector-block span-2">
          <ChainList :rows="chain" :selected-id="selectedId" @select="select" />
        </div>
        <div class="inspector-block span-2">
          <StyleControls
            v-if="currentMeta && currentStyle"
            :meta="currentMeta"
            :style="currentStyle"
            @patch="patch"
            @reset-element="resetElement"
          />
          <div v-else class="stage-note">舞台固定为层叠边界（isolation: isolate）。</div>
        </div>
        <div class="inspector-block span-2">
          <CheckTaskCard :task="task" :check="check" />
        </div>
        <div class="inspector-block span-2">
          <ChangeLog :entries="logs" />
        </div>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.stage-siblings { height: 320px; }
.overlap-grid { position: absolute; inset: 18px; display: grid; grid-template-columns: 1fr; grid-template-rows: 1fr; }
.sib-layer { grid-area: 1 / 1; border-radius: 16px; }
.layer-a { margin: 26px 96px 64px 26px; }
.layer-b { margin: 64px 26px 26px 96px; }
.sib-face { height: 100%; border-radius: 16px; padding: 18px 20px; display: flex; flex-direction: column; gap: 6px; position: relative; overflow: visible; }
.a-face { background: linear-gradient(150deg, #eef2ff, #c7d2fe); border: 1.5px solid #818cf8; box-shadow: 0 16px 34px -16px rgba(67, 56, 202, 0.6); }
.b-face { background: linear-gradient(150deg, #fffbeb, #fde68a); border: 1.5px solid #f59e0b; box-shadow: 0 16px 34px -16px rgba(180, 83, 9, 0.55); }
.big-letter { font-size: 34px; font-weight: 900; line-height: 1; opacity: .35; font-family: var(--mono); }
.a-face .big-letter { color: #4338ca; }
.b-face .big-letter { color: #b45309; }
.sib-face h4 { margin: 0; font-size: 15px; }
.a-face h4 { color: #312e81; }
.b-face h4 { color: #78350f; }
.sib-face p { margin: 0; font-size: 12.5px; line-height: 1.7; }
.a-face p { color: #3730a3; }
.b-face p { color: #92400e; }

.stage-note { font-size: 12.5px; line-height: 1.8; color: var(--ink-soft); background: var(--bg-soft); border: 1px dashed var(--line-strong); border-radius: 10px; padding: 12px 14px; }

@media (max-width: 720px) {
  .stage-siblings { height: 300px; }
  .overlap-grid { inset: 12px; }
  .layer-a { margin: 20px 52px 52px 20px; }
  .layer-b { margin: 52px 20px 20px 52px; }
  .sib-face { padding: 14px; }
  .big-letter { font-size: 26px; }
  .sib-face h4 { font-size: 13.5px; }
  .sib-face p { font-size: 11.5px; }
}
</style>

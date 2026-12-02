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
    id: 'ctx-wrap',
    name: '包裹层 wrap',
    role: 'badge 的祖先 · 默认无上下文；给它 opacity/transform 就会封住子层',
    accent: 'violet',
    defaultStyle: { zIndex: 'auto', position: 'absolute', opacity: 1, transform: noTransform(), overflow: 'visible' },
  },
  {
    id: 'ctx-badge',
    name: '角标 badge',
    role: 'wrap 的子层 · z-index:10，在根上下文里本应压过邻层',
    accent: 'rose',
    defaultStyle: { zIndex: 10, position: 'absolute', opacity: 1, transform: noTransform(), overflow: 'visible' },
  },
  {
    id: 'ctx-neighbor',
    name: '外部邻层 neighbor',
    role: 'wrap 之外的元素 · z-index:5',
    accent: 'amber',
    defaultStyle: { zIndex: 5, position: 'absolute', opacity: 1, transform: noTransform(), overflow: 'visible' },
  },
]

const {
  stageRef, styles, selectedId, chain, logs, hover, check,
  onPointerMove, onPointerLeave, select, patch, resetElement, resetAll, styleOf,
  selectedMeta, selectedStyle,
} = useScenario({ metas: METAS, defaultSelected: 'ctx-badge', anchor: 'ctx-point', expectTopId: 'ctx-neighbor' })

const currentMeta = computed(() => selectedMeta() ?? null)
const currentStyle = computed(() => selectedStyle())

const task: CheckTask = {
  title: '复现：给祖先加 0.98 透明度，z:10 的子层反而被压住',
  goal: '初始时 wrap 没有层叠上下文，badge 的 z-index:10 直接在舞台根上下文里与 neighbor 的 z:5 比较，badge 在前。选中 wrap 并把 opacity 降到 0.98（两步）——wrap 立刻新建层叠上下文，badge 被封装，整组以 auto 层位输给 z:5 的 neighbor。这就是“改提示框 z-index 没用”的机制。',
  anchor: 'ctx-point',
  expectTopId: 'ctx-neighbor',
  passText: '复现成功：检查点最前变成 neighbor。wrap 的 opacity:0.98 新建了层叠上下文，badge 的 z:10 被关在里面；wrap 自身是 z-auto，按普通定位层排在正 z 的 neighbor(z:5) 之下。再把 wrap 的 z-index 调到 10，整组会反超。',
  failText: '现在检查点最前是 badge（z:10 直接参与根上下文比较）。请执行两步：选中 wrap → opacity 调到 0.98，观察检查点翻到 neighbor。',
  steps: [
    {
      label: '选中包裹层 wrap（badge 的祖先）',
      hint: '点左侧紫色大卡片的标题/空白处（点 badge 会选中 badge 本身），或用 chips / 参照列表。',
      apply: () => select('ctx-wrap'),
      done: () => selectedId.value === 'ctx-wrap',
    },
    {
      label: '把 wrap 的 opacity 调到 0.98',
      hint: '右侧透明度滑块拖到 98%（点“执行”自动设置）。注意参照列表里 wrap 会出现「◈ 层叠上下文：opacity: 0.98 < 1」。',
      apply: () => patch('ctx-wrap', 'opacity', 0.98),
      done: () => styles['ctx-wrap'].opacity < 0.999,
    },
  ],
}
</script>

<template>
  <section class="lab-card" id="scenario-context">
    <header class="lab-head">
      <div class="lab-title-row">
        <span class="lab-no">04</span>
        <div>
          <h2>层叠上下文制造机：透明度 / 变换会把整组子层“打包”</h2>
          <p class="desc">
            这里专门验证第 3 项调整的层语义：<code>opacity &lt; 1</code>、<code>transform ≠ none</code>（以及定位 + z-index 数字）都会让一个元素新建层叠上下文。
            一旦 wrap 成为上下文边界，内部 badge 的 <code>z-index:10</code> 就不再和外部 neighbor 的 <code>z-index:5</code> 同场比较——你在 badge 上改再多数字也出不去。
          </p>
        </div>
      </div>
      <div class="lab-actions">
        <span class="head-pill" :class="check?.pass === true ? 'ok' : check?.pass === false ? 'bad' : ''">
          {{ check?.pass === true ? '复现成功：badge 被封装压住' : check?.pass === false ? '当前：badge(z:10) 在最前' : '测量中…' }}
        </span>
        <button type="button" class="reset-btn" @click="resetAll">↺ 恢复本样例</button>
      </div>
    </header>

    <div class="lab-grid">
      <div class="stage-col">
        <div
          ref="stageRef"
          class="stage stage-context"
          data-tone="violet"
          @pointermove="onPointerMove"
          @pointerleave="onPointerLeave"
        >
          <!-- 包裹层 wrap -->
          <div
            class="demo-layer ctx-wrap"
            :class="{ 'is-selected': selectedId === 'ctx-wrap' }"
            :style="styleOf('ctx-wrap')"
            data-el-id="ctx-wrap"
            @click.stop="select('ctx-wrap')"
          >
            <span class="layer-badge" style="background: var(--accent-violet)">ctx-wrap · 祖先（可调 opacity/transform）</span>
            <div class="wrap-face">
              <h4>wrap 包裹层</h4>
              <p>我现在没有层叠上下文：子层 badge 的 z-index 可以直接和外面的 neighbor 比较。</p>

              <!-- 子层 badge -->
              <div
                class="demo-layer ctx-badge"
                :class="{ 'is-selected': selectedId === 'ctx-badge' }"
                :style="styleOf('ctx-badge')"
                data-el-id="ctx-badge"
                @click.stop="select('ctx-badge')"
              >
                <span class="layer-badge" style="background: var(--accent-rose)">badge · z:10</span>
                <div class="badge-face">
                  <strong>z-index: 10</strong>
                  <span>我是 wrap 的子层</span>
                </div>
                <span class="check-anchor" data-anchor="ctx-point" style="left: 80%; top: 80%"></span>
              </div>
            </div>
          </div>

          <!-- 外部邻层 -->
          <div
            class="demo-layer ctx-neighbor"
            :class="{ 'is-selected': selectedId === 'ctx-neighbor' }"
            :style="styleOf('ctx-neighbor')"
            data-el-id="ctx-neighbor"
            @click.stop="select('ctx-neighbor')"
          >
            <span class="layer-badge" style="background: var(--accent-amber)">neighbor · z:5（wrap 外）</span>
            <div class="neighbor-face">
              <h4>外部邻层 neighbor</h4>
              <p>当 wrap 没有上下文时，我（z:5）输给 badge（z:10）；wrap 一旦被 opacity/transform 封装且自身层位更低，我就盖住整组。</p>
            </div>
          </div>

          <div v-if="hover" class="probe-marker" :style="{ left: hover.stageX + 'px', top: hover.stageY + 'px' }"></div>
        </div>
        <ProbeStrip :result="hover" :check="check" />
      </div>

      <aside class="inspector">
        <div class="inspector-block span-2">
          <p class="block-title">点选样例元素</p>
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
.stage-context { height: 330px; }
.ctx-wrap { left: 22px; top: 26px; width: 57%; height: 224px; border-radius: 16px; }
.wrap-face { height: 100%; border-radius: 16px; padding: 16px 18px; background: linear-gradient(150deg, #f5f3ff, #ddd6fe); border: 1.5px solid #a78bfa; box-shadow: 0 16px 34px -18px rgba(124, 58, 237, 0.6); }
.wrap-face h4 { margin: 20px 0 6px; font-size: 15px; color: #4c1d95; }
.wrap-face p { margin: 0; font-size: 12.5px; line-height: 1.7; color: #5b21b6; }

.ctx-badge { width: 132px; position: absolute; right: -20px; top: 30px; border-radius: 12px; }
.badge-face { background: linear-gradient(160deg, #fff1f2, #fecdd3); border: 1.5px solid #fb7185; border-radius: 12px; padding: 12px 12px; box-shadow: 0 14px 30px -12px rgba(190, 18, 60, 0.6); display: flex; flex-direction: column; gap: 3px; }
.badge-face strong { font-family: var(--mono); font-size: 13px; color: #9f1239; }
.badge-face span { font-size: 11px; color: #be123c; font-weight: 600; }
.ctx-badge.is-selected .badge-face { outline: 2px solid var(--brand); outline-offset: 1px; }

.ctx-neighbor { right: 22px; top: 96px; width: 42%; height: 168px; border-radius: 16px; }
.neighbor-face { height: 100%; border-radius: 16px; padding: 20px 18px; background: linear-gradient(150deg, #fffbeb, #fde68a); border: 1.5px solid #f59e0b; box-shadow: 0 16px 34px -16px rgba(180, 83, 9, 0.55); }
.neighbor-face h4 { margin: 18px 0 8px; font-size: 15px; color: #78350f; }
.neighbor-face p { margin: 0; font-size: 12.5px; line-height: 1.7; color: #92400e; }

.stage-note { font-size: 12.5px; line-height: 1.8; color: var(--ink-soft); background: var(--bg-soft); border: 1px dashed var(--line-strong); border-radius: 10px; padding: 12px 14px; }

@media (max-width: 720px) {
  .stage-context { height: 330px; }
  .ctx-wrap { left: 12px; top: 18px; width: 58%; height: 236px; }
  .wrap-face { padding: 14px; }
  .wrap-face h4 { margin-top: 18px; font-size: 13.5px; }
  .wrap-face p { font-size: 11.5px; }
  .ctx-badge { width: 112px; right: -14px; top: 34px; }
  .badge-face { padding: 10px; }
  .badge-face strong { font-size: 12px; }
  .ctx-neighbor { right: 12px; top: 108px; width: 44%; height: 178px; }
  .neighbor-face { padding: 16px 14px; }
  .neighbor-face h4 { margin-top: 16px; font-size: 13.5px; }
  .neighbor-face p { font-size: 11.5px; }
}
</style>

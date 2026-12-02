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

const METAS: LayerMeta[] = [
  {
    id: 'card-a',
    name: '父卡片 A',
    role: '提示框的父层 · 默认 relative + z-index:1，自身形成层叠上下文',
    accent: 'indigo',
    defaultStyle: { zIndex: 1, position: 'relative', opacity: 1, transform: { enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 }, overflow: 'visible' },
  },
  {
    id: 'tip',
    name: '提示框 tip',
    role: '浮层 · z-index 已调到 999，却被父层边界困住',
    accent: 'rose',
    defaultStyle: { zIndex: 999, position: 'absolute', opacity: 1, transform: { enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 }, overflow: 'visible' },
  },
  {
    id: 'card-b',
    name: '隔壁卡片 B',
    role: '与 A 同级的邻卡 · relative + z-index:2',
    accent: 'emerald',
    defaultStyle: { zIndex: 2, position: 'relative', opacity: 1, transform: { enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 }, overflow: 'visible' },
  },
]

const {
  stageRef, styles, selectedId, chain, logs, hover, check,
  onPointerMove, onPointerLeave, select, patch, resetElement, resetAll, styleOf,
  selectedMeta, selectedStyle,
} = useScenario({ metas: METAS, defaultSelected: 'tip', anchor: 'tip-overlap', expectTopId: 'tip' })

const currentMeta = computed(() => selectedMeta() ?? null)
const currentStyle = computed(() => selectedStyle())

const task: CheckTask = {
  title: '提示框回到隔壁卡片之上',
  goal: '默认就是你遇到的情况：tip 的 z-index 已经是 999，交叠处却被卡片 B 盖住。用两步复现“改子层数字没用”，再从祖先入手修复。',
  anchor: 'tip-overlap',
  expectTopId: 'tip',
  passText: '检查点最前已是提示框：父卡片 A 的层位 z:3 高于卡片 B 的 z:2，A 整个上下文（含 tip 的 z:999）一起压过 B。',
  failText: '检查点最前仍是隔壁卡片 B：tip 的 999 被父卡片 A（z:1）的层叠上下文封装，对外只按 A 的层位与 B（z:2）比较。',
  steps: [
    {
      label: '选中父卡片 A（提示框的祖先）',
      hint: '点卡片 A 的标题/空白区域，或用上方元素 chips / 参照列表第 1 行切换选中。',
      apply: () => select('card-a'),
      done: () => selectedId.value === 'card-a',
    },
    {
      label: '把父卡片 A 的 z-index 从 1 改为 3',
      hint: '右侧「层级 z-index」输入 3（点“执行”会自动改）。注意看层变化记录里的“上下文边界”说明。',
      apply: () => patch('card-a', 'zIndex', 3),
      done: () => styles['card-a'].zIndex === 3,
    },
  ],
}
</script>

<template>
  <section class="lab-card" id="scenario-parent">
    <header class="lab-head">
      <div class="lab-title-row">
        <span class="lab-no">01</span>
        <div>
          <h2>父层把子层包住：z-index 被祖先的层叠上下文“收编”</h2>
          <p class="desc">
            提示框 tip 是卡片 A 的子元素，z-index 已设为 999；但卡片 A 自己是 <code>relative + z-index:1</code>，形成了层叠上下文。
            隔壁卡片 B 是 <code>relative + z-index:2</code> —— 比较发生在 A 与 B 之间，tip 的 999 只在 A 内部有效。这正是“改了层级数字还是跑到隔壁卡片底下”的头号原因。
          </p>
        </div>
      </div>
      <div class="lab-actions">
        <span class="head-pill" :class="check?.pass === true ? 'ok' : check?.pass === false ? 'bad' : ''">
          {{ check?.pass === true ? '检查通过：tip 在最前' : check?.pass === false ? '当前：B 压住 tip' : '测量中…' }}
        </span>
        <button type="button" class="reset-btn" @click="resetAll">↺ 恢复本样例</button>
      </div>
    </header>

    <div class="lab-grid">
      <div class="stage-col">
        <div
          ref="stageRef"
          class="stage stage-parent"
          data-tone="indigo"
          @pointermove="onPointerMove"
          @pointerleave="onPointerLeave"
        >
          <div class="row-cards">
            <!-- 父卡片 A -->
            <div
              class="demo-layer card-a"
              :class="{ 'is-selected': selectedId === 'card-a' }"
              :style="styleOf('card-a')"
              data-el-id="card-a"
              @click.stop="select('card-a')"
            >
              <span class="layer-badge" style="background: var(--accent-indigo)">card-a · 父卡片 z:1</span>
              <div class="card-face card-a-face">
                <h4>卡片 A <span class="card-tag">position: relative</span></h4>
                <p>我的子元素提示框会溢出到右侧，和隔壁卡片交叠。</p>
                <!-- 提示框 tip -->
                <div
                  class="demo-layer tip"
                  :class="{ 'is-selected': selectedId === 'tip' }"
                  :style="styleOf('tip')"
                  data-el-id="tip"
                  @click.stop="select('tip')"
                >
                  <span class="layer-badge" style="background: var(--accent-rose)">tip · z-index:999</span>
                  <div class="tip-face">
                    <strong>⏰ 两天前的提示框</strong>
                    <p>我以为把 z-index 调大就能盖过隔壁卡片……</p>
                    <span class="tip-arrow"></span>
                  </div>
                  <span class="check-anchor" data-anchor="tip-overlap" style="right: 12px; top: 54%"></span>
                </div>
              </div>
            </div>

            <!-- 隔壁卡片 B -->
            <div
              class="demo-layer card-b"
              :class="{ 'is-selected': selectedId === 'card-b' }"
              :style="styleOf('card-b')"
              data-el-id="card-b"
              @click.stop="select('card-b')"
            >
              <span class="layer-badge" style="background: var(--accent-emerald)">card-b · 隔壁卡片 z:2</span>
              <div class="card-face card-b-face">
                <h4>卡片 B <span class="card-tag">z-index:2</span></h4>
                <p>我和卡片 A 是同级；A 整个上下文的层位只有 1，所以它的提示框再高也在我下面。</p>
              </div>
            </div>
          </div>

          <div v-if="hover" class="probe-marker" :style="{ left: hover.stageX + 'px', top: hover.stageY + 'px' }"></div>
        </div>
        <ProbeStrip :result="hover" :check="check" />
      </div>

      <aside class="inspector">
        <div class="inspector-block span-2">
          <p class="block-title">点选样例元素（也可以直接点舞台里的卡片 / 提示框）</p>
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
          <div v-else class="stage-note">
            <b>演示舞台</b>：固定 <code>position: relative; isolation: isolate</code> 作为本样例的层叠边界，
            所有 z-index 比较都被限制在舞台内，不会影响页面其他区域。
          </div>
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
.stage-parent { height: 340px; }
.row-cards { position: absolute; inset: 18px; display: flex; gap: 18px; align-items: stretch; }
.card-a, .card-b { flex: 1 1 0; min-width: 0; border-radius: 14px; }
.card-a { background: linear-gradient(160deg, #eef2ff, #e0e7ff); border: 1px solid #c7d2fe; box-shadow: 0 10px 26px -14px rgba(67, 56, 202, 0.5); }
.card-b { background: linear-gradient(160deg, #ecfdf5, #d1fae5); border: 1px solid #a7f3d0; box-shadow: 0 10px 26px -14px rgba(4, 120, 87, 0.45); }
.card-face { padding: 16px 16px 14px; height: 100%; }
.card-face h4 { margin: 18px 0 8px; font-size: 15px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.card-tag { font-family: var(--mono); font-size: 10px; font-weight: 700; background: rgba(255, 255, 255, 0.8); border: 1px solid currentColor; border-radius: 6px; padding: 1px 7px; opacity: .75; }
.card-a .card-tag { color: #4338ca; }
.card-b .card-tag { color: #047857; }
.card-face p { margin: 0; font-size: 12.5px; line-height: 1.7; color: var(--ink-soft); }

.tip { width: 208px; position: absolute; top: 58px; right: -64px; border-radius: 12px; }
.tip-face { position: relative; background: #1e293b; color: #e2e8f0; border-radius: 12px; padding: 13px 14px 12px; box-shadow: 0 18px 38px -12px rgba(15, 23, 42, 0.65); }
.tip-face strong { font-size: 13px; color: #fda4af; }
.tip-face p { margin: 6px 0 0; font-size: 11.5px; line-height: 1.6; color: #cbd5e1; }
.tip-arrow { position: absolute; right: 26px; bottom: -8px; width: 16px; height: 16px; background: #1e293b; transform: rotate(45deg); border-radius: 3px; }
.tip .layer-badge { background: var(--accent-rose); top: -11px; left: 10px; }
.tip.is-selected .tip-face { box-shadow: 0 0 0 2px var(--brand), 0 18px 38px -12px rgba(15, 23, 42, 0.65); }

.stage-note { font-size: 12.5px; line-height: 1.8; color: var(--ink-soft); background: var(--bg-soft); border: 1px dashed var(--line-strong); border-radius: 10px; padding: 12px 14px; }
.stage-note code { font-family: var(--mono); font-size: 11px; background: #fff; border: 1px solid var(--line); border-radius: 5px; padding: 1px 6px; color: var(--brand-dark); }

@media (max-width: 720px) {
  .stage-parent { height: 330px; }
  .row-cards { inset: 12px; gap: 12px; }
  .tip { width: 176px; top: 70px; right: -52px; left: auto; }
  .card-face { padding: 12px; }
  .card-face h4 { margin-top: 16px; font-size: 13.5px; }
  .card-face p { font-size: 11.5px; }
}
</style>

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
    id: 'clip',
    name: '裁切容器 clip-box',
    role: 'overflow:auto 的滚动容器 · 浮层伸出其可视区即被裁切',
    accent: 'sky',
    defaultStyle: { zIndex: 'auto', position: 'absolute', opacity: 1, transform: { enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 }, overflow: 'auto' },
  },
  {
    id: 'pop',
    name: '浮层 pop',
    role: '锚定在滚动内容里的提示浮层 · 尾巴伸出裁切边界',
    accent: 'rose',
    defaultStyle: { zIndex: 2, position: 'absolute', opacity: 1, transform: { enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 }, overflow: 'visible' },
  },
  {
    id: 'behind',
    name: '下方卡片',
    role: '裁切容器之外的卡片 · 裁切解除后会与浮层交叠',
    accent: 'emerald',
    defaultStyle: { zIndex: 1, position: 'absolute', opacity: 1, transform: { enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 }, overflow: 'visible' },
  },
]

const {
  stageRef, styles, selectedId, chain, logs, hover, check,
  onPointerMove, onPointerLeave, select, patch, resetElement, resetAll, styleOf,
  selectedMeta, selectedStyle,
} = useScenario({ metas: METAS, defaultSelected: 'pop', anchor: 'pop-tail', expectTopId: 'pop' })

const currentMeta = computed(() => selectedMeta() ?? null)
const currentStyle = computed(() => selectedStyle())

function clipEl(): HTMLElement | null {
  return stageRef.value?.querySelector<HTMLElement>('[data-el-id="clip"]') ?? null
}
function scrollToPop() {
  const el = clipEl()
  if (el) el.scrollTop = 110
}
function scrollBackTop() {
  const el = clipEl()
  if (el) el.scrollTop = 0
}

const task: CheckTask = {
  title: '让被裁切的浮层尾巴露出来',
  goal: '浮层 pop 的下半截伸出了滚动容器 clip-box 的可视 padding box，默认被 overflow:auto 裁掉，检查点落在下方卡片上。把容器 overflow 改成 visible（两步）即可解除裁切；也可以点“滚动到浮层”验证滚动后探测依然对得上。',
  anchor: 'pop-tail',
  expectTopId: 'pop',
  passText: '检查点最前已是浮层 pop：overflow 改为 visible 后裁切解除，浮层像素真正绘制在该点并凭 z-index:2 压过下方卡片（z:1）。',
  failText: '检查点最前是「下方卡片」：浮层的盒子虽然覆盖该点，却被 clip-box 的 overflow 裁掉（几何上在、绘制上不在）；滚动容器到位也可能改变结果。',
  steps: [
    {
      label: '选中裁切容器 clip-box',
      hint: '点滚动容器的边框/列表空白，或用 chips / 参照列表选中它（注意不是浮层本身）。',
      apply: () => select('clip'),
      done: () => selectedId.value === 'clip',
    },
    {
      label: '把 overflow 从 auto 改为 visible',
      hint: '右侧「容器裁切 overflow」点 visible；观察舞台里浮层立刻完整伸出，并与下方卡片交叠。',
      apply: () => patch('clip', 'overflow', 'visible'),
      done: () => styles['clip'].overflow === 'visible',
    },
  ],
}
</script>

<template>
  <section class="lab-card" id="scenario-clip">
    <header class="lab-head">
      <div class="lab-title-row">
        <span class="lab-no">02</span>
        <div>
          <h2>浮层超出滚动区：被 overflow 裁切，而不是被“盖住”</h2>
          <p class="desc">
            浮层 pop 位于可滚动容器 clip-box 内部，尾巴超出容器可视区。此时在伸出区域移动鼠标，<code>elementsFromPoint</code> 命中的是容器外的下方卡片——
            但原因不是层叠胜负，而是 <code>overflow: auto</code> 把浮层像素裁掉了。试试滚动容器，或把 overflow 改成 visible，两种结果在探测条里会分别说明。
          </p>
        </div>
      </div>
      <div class="lab-actions">
        <span class="head-pill" :class="check?.pass === true ? 'ok' : check?.pass === false ? 'bad' : ''">
          {{ check?.pass === true ? '检查通过：浮层在检查点最前' : check?.pass === false ? '检查点：浮层被裁/未到位' : '测量中…' }}
        </span>
        <button type="button" class="reset-btn" @click="resetAll">↺ 恢复本样例</button>
      </div>
    </header>

    <div class="lab-grid">
      <div class="stage-col">
        <div
          ref="stageRef"
          class="stage stage-clip"
          data-tone="rose"
          @pointermove="onPointerMove"
          @pointerleave="onPointerLeave"
        >
          <div class="scroll-tools">
            <button type="button" class="tool-btn" @click="scrollToPop">滚动到浮层 ↓</button>
            <button type="button" class="tool-btn ghost" @click="scrollBackTop">回到顶部</button>
          </div>

          <!-- 裁切 + 滚动容器 -->
          <div
            class="demo-layer clip-box"
            :class="{ 'is-selected': selectedId === 'clip' }"
            :style="styleOf('clip')"
            data-el-id="clip"
            @click.stop="select('clip')"
          >
            <span class="layer-badge" style="background: var(--accent-sky)">clip · overflow:auto（可滚动）</span>
            <div class="scroll-content">
              <div v-for="i in 12" :key="i" class="row-item">
                <span class="row-dot"></span>
                列表行 {{ i }} · 滚动内容高度 560px
              </div>

              <!-- 浮层 -->
              <div
                class="demo-layer pop"
                :class="{ 'is-selected': selectedId === 'pop' }"
                :style="styleOf('pop')"
                data-el-id="pop"
                @click.stop="select('pop')"
              >
                <span class="layer-badge" style="background: var(--accent-rose)">pop · 浮层 z:2</span>
                <div class="pop-face">
                  <strong>弹出操作面板</strong>
                  <p>我的下半截伸到了滚动容器外面——那里的像素会被裁掉。</p>
                  <span class="pop-btn">知道了</span>
                </div>
                <span class="check-anchor" data-anchor="pop-tail" style="left: 50%; top: 100px"></span>
              </div>
            </div>
          </div>

          <!-- 容器外的下方卡片 -->
          <div
            class="demo-layer behind-card"
            :class="{ 'is-selected': selectedId === 'behind' }"
            :style="styleOf('behind')"
            data-el-id="behind"
            @click.stop="select('behind')"
          >
            <span class="layer-badge" style="background: var(--accent-emerald)">behind · 下方卡片 z:1</span>
            <div class="behind-face">我在裁切容器外面。浮层被裁时，检查点落在我身上；裁切解除后我会和浮层比层叠。</div>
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
.stage-clip { height: 372px; }
.scroll-tools { position: absolute; right: 12px; top: 10px; z-index: 30; display: flex; gap: 6px; }
.tool-btn { border: 1px solid #7dd3fc; background: rgba(255, 255, 255, 0.92); color: #0369a1; border-radius: 8px; font-size: 11.5px; font-weight: 750; padding: 5px 10px; cursor: pointer; box-shadow: 0 2px 8px rgba(2, 132, 199, 0.15); }
.tool-btn:hover { background: #0284c7; color: #fff; }
.tool-btn.ghost { border-color: var(--line-strong); color: var(--ink-soft); }
.tool-btn.ghost:hover { background: #fff; color: var(--ink); border-color: var(--ink); }

.clip-box { left: 14px; right: 14px; top: 40px; height: 206px; border: 1.5px solid #7dd3fc; background: #ffffff; border-radius: 12px; box-shadow: 0 10px 24px -16px rgba(2, 132, 199, 0.6); scrollbar-width: thin; scrollbar-color: #bae6fd transparent; }
.clip-box::-webkit-scrollbar { width: 8px; }
.clip-box::-webkit-scrollbar-thumb { background: #bae6fd; border-radius: 8px; }
.scroll-content { position: relative; height: 560px; }
.row-item { height: 40px; display: flex; align-items: center; gap: 10px; padding: 0 14px; border-bottom: 1px solid #f1f5f9; font-size: 12.5px; color: #475569; }
.row-dot { width: 8px; height: 8px; border-radius: 50%; background: #bae6fd; flex: none; }

.pop { width: 236px; position: absolute; left: 92px; top: 148px; border-radius: 12px; }
.pop-face { background: linear-gradient(160deg, #fff1f2, #ffe4e6); border: 1px solid #fda4af; border-radius: 12px; padding: 12px 14px; box-shadow: 0 16px 34px -14px rgba(190, 18, 60, 0.55); }
.pop-face strong { font-size: 13px; color: #9f1239; }
.pop-face p { margin: 5px 0 9px; font-size: 11.5px; line-height: 1.6; color: #9f1239; opacity: .85; }
.pop-btn { display: inline-block; background: #e11d48; color: #fff; font-size: 11.5px; font-weight: 750; border-radius: 7px; padding: 4px 12px; }
.pop .layer-badge { top: -10px; left: 10px; }
.pop.is-selected .pop-face { outline: 2px solid var(--brand); outline-offset: 1px; }

.behind-card { left: 44px; right: 44px; top: 256px; height: 78px; border-radius: 12px; background: linear-gradient(160deg, #ecfdf5, #d1fae5); border: 1px solid #a7f3d0; box-shadow: 0 10px 24px -16px rgba(4, 120, 87, 0.55); }
.behind-face { padding: 22px 18px 10px; font-size: 12px; line-height: 1.65; color: #065f46; font-weight: 600; }

.stage-note { font-size: 12.5px; line-height: 1.8; color: var(--ink-soft); background: var(--bg-soft); border: 1px dashed var(--line-strong); border-radius: 10px; padding: 12px 14px; }

@media (max-width: 720px) {
  .stage-clip { height: 372px; }
  .clip-box { left: 10px; right: 10px; top: 44px; height: 190px; }
  .pop { width: 190px; left: 40px; top: 150px; }
  .behind-card { left: 18px; right: 18px; top: 268px; height: 86px; }
  .behind-face { padding: 20px 14px 8px; font-size: 11.5px; }
  .scroll-tools { top: 8px; right: 8px; }
  .tool-btn { padding: 4px 8px; font-size: 11px; }
}
</style>

<script setup lang="ts">
import { nextTick, reactive, ref, watch, type CSSProperties } from 'vue'
import type { LayerMeta } from '../lab/types'
import { useStageProbe } from '../lab/useStageProbe'
import ProbeStrip from './ProbeStrip.vue'

const CMP_METAS: LayerMeta[] = [
  { id: 'ca-wrap', name: '左·普通祖先', role: '无层叠上下文', accent: 'indigo', defaultStyle: { zIndex: 'auto', position: 'absolute', opacity: 1, transform: { enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 }, overflow: 'visible' } },
  { id: 'ca-tip', name: '左·提示框 tip', role: 'z-index 与右栏同步', accent: 'rose', defaultStyle: { zIndex: 10, position: 'absolute', opacity: 1, transform: { enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 }, overflow: 'visible' } },
  { id: 'ca-neighbor', name: '左·邻卡', role: 'z-index 与右栏同步', accent: 'emerald', defaultStyle: { zIndex: 5, position: 'absolute', opacity: 1, transform: { enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 }, overflow: 'visible' } },
  { id: 'cb-wrap', name: '右·祖先 wrap', role: '被施加上下文条件', accent: 'violet', defaultStyle: { zIndex: 'auto', position: 'absolute', opacity: 1, transform: { enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 }, overflow: 'visible' } },
  { id: 'cb-tip', name: '右·提示框 tip', role: '同样的 z-index 数字', accent: 'rose', defaultStyle: { zIndex: 10, position: 'absolute', opacity: 1, transform: { enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 }, overflow: 'visible' } },
  { id: 'cb-neighbor', name: '右·邻卡', role: '同样的 z-index 数字', accent: 'emerald', defaultStyle: { zIndex: 5, position: 'absolute', opacity: 1, transform: { enabled: false, tx: 0, ty: 0, scale: 1, rotate: 0 }, overflow: 'visible' } },
]
const metaMap = new Map(CMP_METAS.map((m) => [m.id, m]))
const metaOf = (id: string) => metaMap.get(id)

const cmp = reactive({
  tipZ: 10,
  neighborZ: 5,
  ancestor: 'opacity' as 'none' | 'opacity' | 'transform' | 'zindex',
  ancestorZ: 1,
})

const stageA = ref<HTMLElement | null>(null)
const stageB = ref<HTMLElement | null>(null)
const probeA = useStageProbe({ stageRef: stageA, metaOf, anchor: 'cmp-point' })
const probeB = useStageProbe({ stageRef: stageB, metaOf, anchor: 'cmp-point' })
const { hover: hoverA, check: checkA, onPointerMove: moveA, onPointerLeave: leaveA } = probeA
const { hover: hoverB, check: checkB, onPointerMove: moveB, onPointerLeave: leaveB } = probeB

watch(
  cmp,
  () => {
    nextTick(() => {
      probeA.refreshCheck()
      probeB.refreshCheck()
    })
  },
  { deep: true },
)

function resetCompare() {
  cmp.tipZ = 10
  cmp.neighborZ = 5
  cmp.ancestor = 'opacity'
  cmp.ancestorZ = 1
}
function reproduceBug() {
  cmp.tipZ = 999
  cmp.neighborZ = 5
  cmp.ancestor = 'opacity'
}
function fixCompare() {
  cmp.tipZ = 10
  cmp.neighborZ = 5
  cmp.ancestor = 'none'
}
function onTipNumber(e: Event) {
  const v = Number((e.target as HTMLInputElement).value)
  if (Number.isFinite(v)) cmp.tipZ = Math.max(-999, Math.min(9999, Math.round(v)))
}

const tipStyle = (): CSSProperties => ({
  position: 'absolute',
  left: 'auto',
  right: '-40px',
  top: '30px',
  'z-index': String(cmp.tipZ),
  opacity: '1',
  transform: 'none',
  overflow: 'visible',
})
const neighborStyle = (): CSSProperties => ({
  position: 'absolute',
  right: '14px',
  top: '54px',
  width: '44%',
  height: '118px',
  'z-index': String(cmp.neighborZ),
  opacity: '1',
  transform: 'none',
  overflow: 'visible',
})
const wrapAStyle: CSSProperties = {
  position: 'absolute',
  left: '14px',
  top: '16px',
  width: '56%',
  height: '150px',
  'z-index': 'auto',
  opacity: '1',
  transform: 'none',
  overflow: 'visible',
}
const wrapBStyle = (): CSSProperties => {
  const base: CSSProperties = {
    position: 'absolute',
    left: '14px',
    top: '16px',
    width: '56%',
    height: '150px',
    overflow: 'visible',
  }
  if (cmp.ancestor === 'opacity') return { ...base, 'z-index': 'auto', opacity: '0.98', transform: 'none' }
  if (cmp.ancestor === 'transform') return { ...base, 'z-index': 'auto', opacity: '1', transform: 'translate(0px, 0px)' }
  if (cmp.ancestor === 'zindex') return { ...base, 'z-index': String(cmp.ancestorZ), opacity: '1', transform: 'none' }
  return { ...base, 'z-index': 'auto', opacity: '1', transform: 'none' }
}

const ancestorLabel = () => {
  switch (cmp.ancestor) {
    case 'none':
      return '祖先无上下文（和左栏一样）'
    case 'opacity':
      return '祖先 opacity: 0.98 → 新建层叠上下文'
    case 'transform':
      return '祖先 transform: translate(0,0) → 新建层叠上下文'
    case 'zindex':
      return `祖先 relative + z-index:${cmp.ancestorZ} → 新建层叠上下文`
  }
}

const leftRuleWins = () => cmp.tipZ > cmp.neighborZ
const rightWrapLevel = () => (cmp.ancestor === 'zindex' ? cmp.ancestorZ : 0)
const rightTrapped = () => cmp.ancestor !== 'none' && rightWrapLevel() <= cmp.neighborZ
const rightRuleWins = () => (cmp.ancestor === 'none' ? cmp.tipZ > cmp.neighborZ : rightWrapLevel() > cmp.neighborZ)

function rightRuleText(): string {
  if (cmp.ancestor === 'none') {
    const win = cmp.tipZ > cmp.neighborZ
    return `祖先无上下文：tip(${cmp.tipZ}) ${win ? '>' : '≤'} 邻卡(${cmp.neighborZ}) → ${win ? '提示框在前' : '邻卡在前（平手时 DOM 后者胜）'}`
  }
  const lvl = rightWrapLevel()
  const win = lvl > cmp.neighborZ
  return `祖先自身层位(${lvl}) ${win ? '>' : '≤'} 邻卡(${cmp.neighborZ}) → ${win ? '整组（含 tip）在前' : '整组被邻卡压住'}`
}

const measuredA = () => checkA.value?.topId === 'ca-tip'
const measuredB = () => checkB.value?.topId === 'cb-tip'
</script>

<template>
  <section class="lab-card" id="compare">
    <header class="lab-head">
      <div class="lab-title-row">
        <span class="lab-no">05</span>
        <div>
          <h2>对照预览：同一个调整，放在元素自身 vs 放在祖先上</h2>
          <p class="desc">
            两栏的提示框使用<strong>完全相同</strong>的 z-index 数值、邻卡使用相同数值；唯一区别是右栏的祖先 wrap 可以被施加层叠上下文条件。
            移动鼠标到两栏交叠处，或直接看每栏检查点的实测结果——判断“同样的调整为什么结果不同”。
          </p>
        </div>
      </div>
      <div class="lab-actions">
        <div class="cmp-actions">
          <button type="button" class="cmp-btn" @click="reproduceBug">一键复刻原 bug（tip=999 + 祖先 opacity）</button>
          <button type="button" class="cmp-btn ghost" @click="fixCompare">改成无上下文对照</button>
          <button type="button" class="reset-btn" @click="resetCompare">↺ 重置对照</button>
        </div>
      </div>
    </header>

    <div class="compare-controls">
      <div class="cc-ctrl">
        <label>两栏提示框 z-index（同步） <b>{{ cmp.tipZ }}</b></label>
        <div style="display:flex; gap:10px; align-items:center">
          <input type="range" min="-10" max="30" step="1" v-model.number="cmp.tipZ" />
          <input class="num" type="number" min="-999" max="9999" :value="cmp.tipZ" @change="onTipNumber" style="width:74px" />
        </div>
      </div>
      <div class="cc-ctrl">
        <label>两栏邻卡 z-index（同步） <b>{{ cmp.neighborZ }}</b></label>
        <input type="range" min="0" max="20" step="1" v-model.number="cmp.neighborZ" />
      </div>
      <div class="cc-ctrl">
        <label>右栏祖先 wrap 的条件</label>
        <select v-model="cmp.ancestor">
          <option value="none">无（普通祖先，对照左栏）</option>
          <option value="opacity">opacity: 0.98</option>
          <option value="transform">transform: translate(0,0)</option>
          <option value="zindex">relative + z-index 数字</option>
        </select>
      </div>
      <div v-if="cmp.ancestor === 'zindex'" class="cc-ctrl">
        <label>右栏祖先自己的 z-index <b>{{ cmp.ancestorZ }}</b></label>
        <input type="range" min="-5" max="20" step="1" v-model.number="cmp.ancestorZ" />
      </div>
    </div>

    <div class="compare-grid">
      <!-- 左栏：调整作用在提示框自身，祖先无上下文 -->
      <div class="compare-col">
        <h3>左栏 · 调整放在提示框自身</h3>
        <p class="cc-sub">祖先 wrap 只是 <code>relative + z-index:auto</code>，不创建层叠上下文；tip 的 z-index 直接在舞台根上下文里与邻卡比较。</p>
        <div ref="stageA" class="stage cmp-stage" data-tone="indigo" @pointermove="moveA" @pointerleave="leaveA">
          <div class="cmp-layer cmp-wrap" data-el-id="ca-wrap" :style="wrapAStyle">
            <span class="layer-badge" style="background: var(--accent-indigo)">ca-wrap · 无上下文</span>
            <div class="cmp-wrap-face"></div>
            <div class="cmp-layer cmp-tip" data-el-id="ca-tip" :style="tipStyle()">
              <span class="layer-badge" style="background: var(--accent-rose)">ca-tip · z={{ cmp.tipZ }}</span>
              <div class="cmp-tip-face"><strong>提示框</strong><span>我的 z 直接参与外层比较</span></div>
              <span class="check-anchor" data-anchor="cmp-point" style="left: 82%; top: 56%"></span>
            </div>
          </div>
          <div class="cmp-layer cmp-neighbor" data-el-id="ca-neighbor" :style="neighborStyle()">
            <span class="layer-badge" style="background: var(--accent-emerald)">ca-neighbor · z={{ cmp.neighborZ }}</span>
            <div class="cmp-neighbor-face">邻卡</div>
          </div>
          <div v-if="hoverA" class="probe-marker" :style="{ left: hoverA.stageX + 'px', top: hoverA.stageY + 'px' }"></div>
        </div>
        <ProbeStrip :result="hoverA" :check="checkA" />
        <p class="cc-measure">
          规则推断：tip({{ cmp.tipZ }}) {{ leftRuleWins() ? '>' : '≤' }} 邻卡({{ cmp.neighborZ }})
          → <b :class="leftRuleWins() ? 'txt-win' : 'txt-lose'">{{ leftRuleWins() ? '提示框在前' : '邻卡在前（平手时 DOM 后者胜）' }}</b>
          ｜实测检查点：<b :class="measuredA() ? 'txt-win' : 'txt-lose'">{{ checkA?.topName ?? '测量中' }}</b>
        </p>
      </div>

      <!-- 右栏：同样的调整，但祖先带上下文条件 -->
      <div class="compare-col">
        <h3>右栏 · 同样的 z-index，改动被祖先封装</h3>
        <p class="cc-sub">{{ ancestorLabel() }}；于是 cb-tip 的 z-index 被关在 cb-wrap 内部，对外只按 wrap 自己的层位与邻卡比较。</p>
        <div ref="stageB" class="stage cmp-stage" data-tone="violet" @pointermove="moveB" @pointerleave="leaveB">
          <div class="cmp-layer cmp-wrap" data-el-id="cb-wrap" :style="wrapBStyle()">
            <span class="layer-badge" style="background: var(--accent-violet)">cb-wrap · {{ cmp.ancestor === 'none' ? '无上下文' : '上下文边界' }}</span>
            <div class="cmp-wrap-face"></div>
            <div class="cmp-layer cmp-tip" data-el-id="cb-tip" :style="tipStyle()">
              <span class="layer-badge" style="background: var(--accent-rose)">cb-tip · z={{ cmp.tipZ }}</span>
              <div class="cmp-tip-face"><strong>提示框</strong><span>同样的 z，却出不去祖先</span></div>
              <span class="check-anchor" data-anchor="cmp-point" style="left: 82%; top: 56%"></span>
            </div>
          </div>
          <div class="cmp-layer cmp-neighbor" data-el-id="cb-neighbor" :style="neighborStyle()">
            <span class="layer-badge" style="background: var(--accent-emerald)">cb-neighbor · z={{ cmp.neighborZ }}</span>
            <div class="cmp-neighbor-face">邻卡</div>
          </div>
          <div v-if="hoverB" class="probe-marker" :style="{ left: hoverB.stageX + 'px', top: hoverB.stageY + 'px' }"></div>
        </div>
        <ProbeStrip :result="hoverB" :check="checkB" />
        <p class="cc-measure">
          规则推断：{{ rightRuleText() }}
          ｜实测检查点：<b :class="measuredB() ? 'txt-win' : 'txt-lose'">{{ checkB?.topName ?? '测量中' }}</b>
        </p>
      </div>
    </div>

    <div class="compare-verdict">
      <p style="margin:0">
        <b>判断结论：</b>z-index 不是全局排行榜，它只在<strong>最近的层叠上下文</strong>内部排序。左栏把数字加在提示框自身、且沿途没有上下文边界，所以 {{ cmp.tipZ }} 直接生效；
        右栏的提示框带着一模一样的 {{ cmp.tipZ }}，但祖先 wrap 的「{{ ancestorLabel() }}」制造了新的上下文，tip 被打包进 wrap 这个整体——
        外面的邻卡只和 wrap 的层位（{{ cmp.ancestor === 'zindex' ? cmp.ancestorZ : 'auto ≈ 0 级普通定位层' }}）比较。
      </p>
      <div class="cv-row">
        <span class="cv-tag" :class="measuredA() ? 'win' : 'lose'">左栏实测</span>
        <span>{{ checkA?.detail ?? '正在测量左栏检查点…' }}</span>
      </div>
      <div class="cv-row">
        <span class="cv-tag" :class="measuredB() ? 'win' : 'lose'">右栏实测</span>
        <span>{{ checkB?.detail ?? '正在测量右栏检查点…' }}</span>
      </div>
      <p style="margin:8px 0 0">
        <b>回到你的问题：</b>提示框前两天跑到隔壁卡片底下、改它自己的层级数字没用，大概率是它的某个祖先（卡片容器）已经因为
        <code>z-index + 定位</code>、<code>opacity&lt;1</code>、<code>transform</code>、<code>filter</code> 或 <code>isolation: isolate</code>
        形成了层叠上下文。修复方向是<strong>调整那个祖先的层位或去掉上下文创建条件</strong>，而不是继续加大提示框的 z-index——本页 01/04 号样例就是这个过程。
      </p>
    </div>
  </section>
</template>

<style scoped>
.cmp-stage { height: 216px; }
.cmp-layer { cursor: default; }
.cmp-wrap-face { position: absolute; inset: 0; border-radius: 12px; background: rgba(99, 102, 241, 0.10); border: 1.5px dashed #a5b4fc; }
.cmp-col:nth-child(2) .cmp-wrap-face { background: rgba(124, 58, 237, 0.10); border-color: #c4b5fd; }
.cmp-tip { width: 186px; border-radius: 10px; }
.cmp-tip-face { background: #1e293b; color: #e2e8f0; border-radius: 10px; padding: 9px 11px; box-shadow: 0 14px 28px -12px rgba(15, 23, 42, 0.6); display: flex; flex-direction: column; gap: 2px; }
.cmp-tip-face strong { font-size: 12px; color: #fda4af; }
.cmp-tip-face span { font-size: 10.5px; color: #cbd5e1; line-height: 1.4; }
.cmp-tip .layer-badge { top: -9px; left: 8px; font-size: 9.5px; }
.cmp-neighbor-face { height: 100%; border-radius: 12px; display: grid; place-items: center; font-weight: 800; font-size: 13px; }
.cmp-neighbor[data-el-id='ca-neighbor'] .cmp-neighbor-face { background: linear-gradient(150deg, #ecfdf5, #a7f3d0); border: 1.5px solid #34d399; color: #065f46; }
.cmp-neighbor[data-el-id='cb-neighbor'] .cmp-neighbor-face { background: linear-gradient(150deg, #ecfdf5, #a7f3d0); border: 1.5px solid #34d399; color: #065f46; }
.cmp-neighbor .layer-badge { top: 6px; left: 8px; }
.cc-measure { margin: 10px 2px 0; font-size: 11.5px; line-height: 1.7; color: var(--ink-faint); }
.txt-win { color: #047857; }
.txt-lose { color: #be123c; }
.num { padding: 6px 8px; border: 1px solid var(--line-strong); border-radius: 8px; font-size: 13px; background: #fff; color: var(--ink); }
.cc-ctrl input[type='range'] { flex: 1; accent-color: var(--brand); }
.compare-controls .cc-ctrl { min-width: 0; }

@media (max-width: 720px) {
  .cmp-stage { height: 212px; }
  .cmp-tip { width: 168px; }
  .cmp-tip-face span { display: none; }
}
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { GestureEngine, type RegionId, type Vec } from './gesture/engine'
import type { Metrics, ScriptEvent } from './gesture/scripts'
import DebugPanel from './components/DebugPanel.vue'
import ReplayPanel from './components/ReplayPanel.vue'

const SIZE = 260
const CELL = 20
const CELLS = SIZE / CELL

const engine = new GestureEngine()
const tick = ref(0)
engine.onChange = () => {
  tick.value++
}

const phoneRef = ref<HTMLElement | null>(null)
const pageVpRef = ref<HTMLElement | null>(null)
const contentRef = ref<HTMLElement | null>(null)
const zoomRef = ref<HTMLElement | null>(null)

const snap = computed(() => {
  void tick.value
  return engine.snapshot()
})
const zoomStyle = computed(() => ({
  transform: `translate(${snap.value.tx}px, ${snap.value.ty}px) scale(${snap.value.scale})`,
}))
const stripStyle = computed(() => ({ transform: `translateX(${snap.value.stripOffset}px)` }))
const pageStyle = computed(() => ({ transform: `translateY(${-snap.value.pageScroll}px)` }))

// 编号网格插图数据
const gridLines = Array.from({ length: CELLS + 1 }, (_, i) => i * CELL)
const cellNums = Array.from({ length: CELLS * CELLS }, (_, i) => ({
  n: i + 1,
  x: (i % CELLS) * CELL + CELL / 2,
  y: Math.floor(i / CELLS) * CELL + CELL / 2 + 3,
}))

const showDebug = ref(true)
const tapFlash = ref('')

function toLocal(client: Vec): Vec {
  const r = zoomRef.value!.getBoundingClientRect()
  return { x: client.x - r.left, y: client.y - r.top }
}

function onDown(e: PointerEvent) {
  const el = (e.target as Element).closest?.('[data-region]') as HTMLElement | null
  if (!el || !phoneRef.value!.contains(el)) return
  const region = el.dataset.region as RegionId
  const client = { x: e.clientX, y: e.clientY }
  engine.pointerDown(region, e.pointerId, client, region === 'zoom' ? toLocal(client) : null)
}
function onMove(e: PointerEvent) {
  const region = engine.regionOf(e.pointerId)
  if (!region) return
  const client = { x: e.clientX, y: e.clientY }
  engine.pointerMove(e.pointerId, client, region === 'zoom' ? toLocal(client) : null)
}
function onUp(e: PointerEvent) {
  engine.pointerUp(e.pointerId)
}
function onCancel(e: PointerEvent) {
  engine.pointerCancel(e.pointerId)
}
function onWheel(e: WheelEvent) {
  engine.wheel(e.deltaY)
}

/** 按钮点击: 若本次手势发生过位移(扫过/拖动), 则吞掉 click */
function onBtn(name: string) {
  if (engine.takeSuppressClick()) {
    engine.note('tap-blocked', `拖动经过「${name}」, 点击被拦截`)
    return
  }
  engine.note('click', `「${name}」被点击`)
  tapFlash.value = name
  setTimeout(() => (tapFlash.value = ''), 600)
}

// ---- 脚本重放: 把 (区域, 比例) 换算成 client 坐标, 派发真实 PointerEvent ----
function dispatchReplay(ev: ScriptEvent) {
  const map: Record<RegionId, HTMLElement> = {
    zoom: zoomRef.value!,
    strip: phoneRef.value!.querySelector('[data-region="strip"]') as HTMLElement,
    page: pageVpRef.value!,
  }
  const el = map[ev.region]
  const r = el.getBoundingClientRect()
  const type = { down: 'pointerdown', move: 'pointermove', up: 'pointerup', cancel: 'pointercancel' }[ev.type]
  el.dispatchEvent(
    new PointerEvent(type, {
      pointerId: ev.id,
      clientX: r.left + ev.fx * r.width,
      clientY: r.top + ev.fy * r.height,
      bubbles: true,
      isPrimary: ev.id === 1,
    }),
  )
}

const metrics = computed<Metrics>(() => ({
  zoomW: engine.zoom.vw,
  zoomH: engine.zoom.vh,
  stripStep: engine.strip.step,
  pageVpH: pageVpRef.value?.clientHeight ?? 0,
}))

onMounted(() => {
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onCancel)
  const zr = zoomRef.value!
  engine.zoom.setViewport(zr.clientWidth, zr.clientHeight)
  engine.page.max = Math.max(0, contentRef.value!.offsetHeight - pageVpRef.value!.clientHeight)
})
onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onMove)
  window.removeEventListener('pointerup', onUp)
  window.removeEventListener('pointercancel', onCancel)
})
</script>

<template>
  <div class="lab">
    <div class="phone-col">
      <div class="phone" ref="phoneRef" @pointerdown="onDown" @wheel.prevent="onWheel">
        <div class="statusbar">展品详情 · 手势仲裁实验页</div>
        <div class="page-viewport" data-region="page" ref="pageVpRef">
          <div class="page-content" ref="contentRef" :style="pageStyle">
            <header class="exhibit-head">
              <h1>青釉刻花盏</h1>
              <p>北宋 · 耀州窑 · 高 6.8cm / 口径 12.4cm</p>
            </header>
            <p class="desc">
              实验说明：下面图片条可横滑；第一张是编号网格插图，单指可拖、双指可放大。
              放大后拖到图边继续外拖，会按方向交接给图片条或页面；普通大小下斜向拖动只锁定一个方向。
              用鼠标即可操作（拖 = 单指），双指与取消请用右侧脚本重放。
            </p>
            <section class="strip" data-region="strip">
              <div class="strip-viewport">
                <div class="strip-track" :class="{ anim: !snap.stripDragging }" :style="stripStyle">
                  <div class="card zoom-card">
                    <div class="zoom-viewport" data-region="zoom" ref="zoomRef">
                      <div class="zoom-content" :style="zoomStyle">
                        <svg :width="SIZE" :height="SIZE" :viewBox="`0 0 ${SIZE} ${SIZE}`">
                          <rect :width="SIZE" :height="SIZE" fill="#f4f1ea" />
                          <line
                            v-for="x in gridLines"
                            :key="'v' + x"
                            :x1="x"
                            y1="0"
                            :x2="x"
                            :y2="SIZE"
                            stroke="#cfc6b4"
                            stroke-width="1"
                          />
                          <line
                            v-for="y in gridLines"
                            :key="'h' + y"
                            x1="0"
                            :y1="y"
                            :x2="SIZE"
                            :y2="y"
                            stroke="#cfc6b4"
                            stroke-width="1"
                          />
                          <line x1="0" y1="0" :x2="SIZE" :y2="SIZE" stroke="#d98c4a" stroke-dasharray="6 4" />
                          <line :x1="SIZE" y1="0" x2="0" :y2="SIZE" stroke="#d98c4a" stroke-dasharray="6 4" />
                          <circle cx="130" cy="130" r="34" fill="none" stroke="#b3543f" stroke-width="2" />
                          <text
                            v-for="c in cellNums"
                            :key="c.n"
                            :x="c.x"
                            :y="c.y"
                            font-size="8"
                            text-anchor="middle"
                            fill="#6b6152"
                          >
                            {{ c.n }}
                          </text>
                        </svg>
                      </div>
                    </div>
                    <div class="card-label">插图 A · 编号网格 · 可缩放拖看</div>
                  </div>
                  <div v-for="i in 4" :key="i" class="card ph-card" :class="'c' + i">
                    <span class="big">{{ i + 1 }}</span>
                    <div class="ph-label">图版 {{ i + 1 }}</div>
                  </div>
                </div>
              </div>
              <div class="dots">
                <i v-for="i in 5" :key="i" :class="{ on: snap.stripIndex === i - 1 }"></i>
              </div>
            </section>
            <p class="desc">
              盏身施青釉，釉面开片细密，内壁刻缠枝花卉纹。此段为说明文字，占据纵向滚动空间，
              便于验证「图内拖动 / 图片条横滑 / 页面滚动」三层之间的交接。
            </p>
            <div class="actions">
              <button
                v-for="b in ['收藏', '分享', '导览']"
                :key="b"
                :class="{ flash: tapFlash === b }"
                @click="onBtn(b)"
              >
                {{ b }}
              </button>
            </div>
            <p class="desc" v-for="i in 6" :key="i">
              补充说明 {{ i }}：拖动经过按钮不会触发点击，只有真正的点按才有效。
              出土记录、流传经历、修复档案与展签信息依次排布，构成详情页的纵向阅读流。
            </p>
            <footer class="foot">— 内容结束 —</footer>
          </div>
        </div>
      </div>
      <p class="hint">鼠标拖动 = 单指操作；双指缩放 / pointercancel 请用右侧脚本重放。</p>
    </div>
    <aside class="side">
      <label class="toggle">
        <input type="checkbox" v-model="showDebug" />
        显示调试视图
      </label>
      <DebugPanel v-if="showDebug" :snap="snap" :log="engine.log" :tick="tick" />
      <ReplayPanel :engine="engine" :metrics="metrics" :dispatch="dispatchReplay" />
    </aside>
  </div>
</template>

<style>
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  font-family: -apple-system, 'PingFang SC', 'Helvetica Neue', sans-serif;
  background: #1e2126;
  color: #e8e4da;
}
</style>

<style scoped>
.lab {
  display: flex;
  gap: 28px;
  padding: 24px;
  justify-content: center;
  align-items: flex-start;
  flex-wrap: wrap;
}
.phone {
  width: 390px;
  border-radius: 24px;
  border: 1px solid #444a53;
  background: #faf7f0;
  color: #2c2a26;
  overflow: hidden;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.45);
}
.statusbar {
  padding: 10px 14px;
  font-size: 12px;
  background: #2c2a26;
  color: #e8e4da;
}
.page-viewport {
  height: 640px;
  overflow: hidden;
  position: relative;
}
.page-content {
  will-change: transform;
}
.exhibit-head {
  padding: 18px 16px 4px;
}
.exhibit-head h1 {
  margin: 0 0 4px;
  font-size: 22px;
}
.exhibit-head p {
  margin: 0;
  font-size: 12px;
  color: #8a8172;
}
.desc {
  padding: 0 16px;
  font-size: 13px;
  line-height: 1.7;
  color: #4c463c;
}
.strip {
  margin: 14px 0 4px;
}
.strip-viewport {
  overflow: hidden;
}
.strip-track {
  display: flex;
  gap: 12px;
  padding: 0 16px;
  will-change: transform;
}
.strip-track.anim {
  transition: transform 0.25s ease;
}
.card {
  flex: 0 0 260px;
  width: 260px;
}
.zoom-viewport {
  width: 260px;
  height: 260px;
  overflow: hidden;
  border-radius: 10px;
  background: #f4f1ea;
  box-shadow: inset 0 0 0 1px #d8d0bf;
  cursor: grab;
}
.zoom-content {
  width: 260px;
  height: 260px;
  transform-origin: 0 0;
  will-change: transform;
}
.card-label {
  font-size: 12px;
  color: #8a8172;
  padding-top: 6px;
}
.ph-card {
  height: 260px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
  color: rgba(255, 255, 255, 0.9);
}
.ph-card .big {
  font-size: 64px;
  font-weight: 700;
}
.ph-label {
  position: absolute;
  bottom: 8px;
  left: 10px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.75);
}
.c1 {
  background: repeating-linear-gradient(45deg, #5b7a8c 0 14px, #527083 14px 28px);
}
.c2 {
  background: repeating-linear-gradient(-45deg, #7a8c5b 0 14px, #6e7f52 14px 28px);
}
.c3 {
  background: repeating-linear-gradient(90deg, #8c5b6e 0 14px, #805265 14px 28px);
}
.c4 {
  background: repeating-linear-gradient(0deg, #8c7a5b 0 14px, #7f6f52 14px 28px);
}
.dots {
  display: flex;
  gap: 6px;
  justify-content: center;
  padding: 10px;
}
.dots i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #c9c0ae;
}
.dots i.on {
  background: #8a5a33;
}
.actions {
  display: flex;
  gap: 10px;
  padding: 10px 16px;
}
.actions button {
  flex: 1;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid #b9a77f;
  background: #fffdf7;
  font-size: 14px;
  cursor: pointer;
  transition: background 0.2s;
}
.actions button.flash {
  background: #ffe9a8;
}
.foot {
  text-align: center;
  color: #a39a88;
  padding: 24px;
  font-size: 12px;
}
.hint {
  margin-top: 10px;
  font-size: 12px;
  color: #8b93a3;
  text-align: center;
}
.side {
  width: 460px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.toggle {
  font-size: 13px;
  color: #b9bec8;
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>

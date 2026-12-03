<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import NumberWheel from './components/NumberWheel.vue';
import TapeStrip from './components/TapeStrip.vue';
import ReadoutPanel from './components/ReadoutPanel.vue';
import LogPanel from './components/LogPanel.vue';
import { useCounterStore, MARKS } from './lib/useCounter';
import { betweenInfo, signOf } from './lib/counter';

const store = useCounterStore();

const scale = ref<'fine' | 'coarse'>('fine');
const readMode = ref<'relative' | 'absolute'>('relative');
const dragging = ref(false);
const animating = ref(false);
const dragStartPos = ref(0);
const distanceInput = ref('');

const controlsDisabled = computed(() => animating.value);
const activeValue = computed(() =>
  readMode.value === 'relative' ? store.relValue.value : store.pos.value,
);
const lastPassedTick = computed(() => betweenInfo(activeValue.value).passedTick);
const sign = computed(() => signOf(activeValue.value));
const originText = computed(() =>
  store.zeroStack.value.length === 0
    ? '尚未置零，零点 = 起始点（刻度 0）'
    : `当前零点 = 实际刻度 ${store.origin.value.toFixed(1)}，共 ${store.zeroStack.value.length} 层清零`,
);

/* ---------------- 拖动 ---------------- */

function onDragStart() {
  dragging.value = true;
  dragStartPos.value = store.pos.value;
}
function onDrag(delta: number) {
  store.dragTo(store.pos.value + delta);
}
function onDragEnd() {
  if (!dragging.value) return;
  dragging.value = false;
  store.endDrag(dragStartPos.value);
}

/* ---------------- 小步移动 / 直接输入 ---------------- */

function nudge(delta: number) {
  if (controlsDisabled.value) return;
  store.applyDelta(delta, '按键小步');
}

function applyInput() {
  if (controlsDisabled.value) return;
  const v = Number(distanceInput.value);
  if (!Number.isFinite(v) || Math.abs(v) < 1e-9) {
    store.pushLog('warn', '请输入有效的距离数字（可正可负，单位：格）');
    return;
  }
  store.applyDelta(v, '输入距离');
  distanceInput.value = '';
}

/* ---------------- 置零 / 撤销 / 重置 ---------------- */

function zeroAtMark(m: { id: string; coord: number }) {
  if (controlsDisabled.value) return;
  store.zeroAt(m.coord, m.id);
}

function undoZero() {
  if (controlsDisabled.value) return;
  store.undoZero();
}

function resetAll() {
  if (controlsDisabled.value) return;
  distanceInput.value = '';
  store.resetAll();
}

/* ---------------- 键盘 ---------------- */

function onKey(ev: KeyboardEvent) {
  const target = ev.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
  switch (ev.key) {
    case 'ArrowRight':
    case 'ArrowUp':
      ev.preventDefault();
      nudge(0.1);
      break;
    case 'ArrowLeft':
    case 'ArrowDown':
      ev.preventDefault();
      nudge(-0.1);
      break;
    case 'PageUp':
      ev.preventDefault();
      nudge(1);
      break;
    case 'PageDown':
      ev.preventDefault();
      nudge(-1);
      break;
  }
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));

/* ---------------- 样例动画 ---------------- */

function animate(steps: { delta: number; label: string }[]) {
  if (animating.value) return;
  animating.value = true;
  let i = 0;
  const run = () => {
    if (i >= steps.length) {
      animating.value = false;
      return;
    }
    const { delta, label } = steps[i++];
    store.applyDelta(delta, label);
    window.setTimeout(run, 850);
  };
  run();
}

/** 样例一:先到 99,再一次跨过 100 —— 个位、十位连着进位(并带动百位)。 */
function sampleCarry() {
  store.resetAll();
  store.pushLog('info', '样例一:从 0 先走到 99,再一次拉过 12 格,跨过 100 观察连着进位');
  animate([
    { delta: 99, label: '样例预备移动' },
    { delta: 12, label: '样例① 跨过两位连着进位' },
  ]);
}

/** 样例二:走到 5.4 后倒拉 8 格,跨过 0 到起点之前,观察连续借位与负读数。 */
function sampleBorrow() {
  store.resetAll();
  store.pushLog('info', '样例二:先走到 5.4,再倒拉 8 格,退过起点 0 到 -2.6');
  animate([
    { delta: 5.4, label: '样例预备移动' },
    { delta: -8, label: '样例② 倒拉到起点之前' },
  ]);
}
</script>

<template>
  <div class="page">
    <header class="page-head">
      <h1>纸带卷轮读数模拟器</h1>
      <p class="subtitle">
        三只数字轮记录纸带累计走过的格数（单位：格，1 格 = 1 cm）。
        可拖主轮或纸带、用按键小步移动、直接输入距离；越过整圈自动进位，倒拉自动借位。
      </p>
    </header>

    <!-- 数字轮 -->
    <section class="card wheels-card">
      <div class="wheels">
        <NumberWheel
          :value="activeValue"
          :place="2"
          label="百位"
          :sign="sign"
          :draggable="false"
          :disabled="controlsDisabled"
        />
        <NumberWheel
          :value="activeValue"
          :place="1"
          label="十位"
          :sign="0"
          :draggable="false"
          :disabled="controlsDisabled"
        />
        <NumberWheel
          :value="activeValue"
          :place="0"
          label="个位（主轮，可上下拖）"
          :sign="0"
          draggable
          :disabled="controlsDisabled"
          @nudge="nudge"
          @drag-start="onDragStart"
          @drag="onDrag"
          @drag-end="onDragEnd"
        />
      </div>
      <p class="hint">
        主轮向下拖为正向拉纸带，向上拖为倒拉；十位、百位按同一几何规则随动（十位转 1 圈 = 个位 10 圈）。
        键盘：<kbd>→</kbd>/<kbd>↑</kbd> +0.1 格，<kbd>←</kbd>/<kbd>↓</kbd> −0.1 格，<kbd>PgUp</kbd>/<kbd>PgDn</kbd> ±1 格。
      </p>
    </section>

    <!-- 控制区 -->
    <section class="card controls-card">
      <div class="control-row">
        <div class="ctl-group">
          <span class="ctl-label">小步移动</span>
          <button :disabled="controlsDisabled" @click="nudge(-1)">−1 格</button>
          <button :disabled="controlsDisabled" @click="nudge(-0.1)">−0.1</button>
          <button :disabled="controlsDisabled" @click="nudge(0.1)">+0.1</button>
          <button :disabled="controlsDisabled" @click="nudge(1)">+1 格</button>
        </div>
        <div class="ctl-group">
          <span class="ctl-label">直接输入拉过的距离</span>
          <input
            v-model="distanceInput"
            type="number"
            step="0.1"
            placeholder="如 12 或 -8.5"
            :disabled="controlsDisabled"
            @keydown.enter="applyInput"
          />
          <button class="primary" :disabled="controlsDisabled" @click="applyInput">移动</button>
        </div>
      </div>

      <div class="control-row">
        <div class="ctl-group">
          <span class="ctl-label">纸带刻度</span>
          <div class="segmented">
            <button
              :class="{ on: scale === 'coarse' }"
              :disabled="controlsDisabled"
              @click="scale = 'coarse'"
            >粗刻线（每 10 格一条）</button>
            <button
              :class="{ on: scale === 'fine' }"
              :disabled="controlsDisabled"
              @click="scale = 'fine'"
            >细刻线（每 0.1 格一条）</button>
          </div>
        </div>
        <div class="ctl-group">
          <span class="ctl-label">读数方式（纸带与记号不动）</span>
          <div class="segmented">
            <button
              :class="{ on: readMode === 'relative' }"
              :disabled="controlsDisabled"
              @click="readMode = 'relative'"
            >相对读数</button>
            <button
              :class="{ on: readMode === 'absolute' }"
              :disabled="controlsDisabled"
              @click="readMode = 'absolute'"
            >实际距离</button>
          </div>
        </div>
      </div>

      <div class="control-row">
        <div class="ctl-group">
          <span class="ctl-label">在记号处置零</span>
          <button
            v-for="m in MARKS"
            :key="m.id"
            class="mark-btn"
            :style="{ borderColor: m.color, color: m.color }"
            :disabled="controlsDisabled"
            @click="zeroAtMark({ id: m.id, coord: m.coord })"
          >记号 {{ m.id }}（刻度 {{ m.coord }}）</button>
          <button :disabled="!store.canUndoZero.value || controlsDisabled" @click="undoZero">
            撤销上一次清零
          </button>
          <button :disabled="controlsDisabled" @click="resetAll">全部重置</button>
        </div>
      </div>
      <p class="hint zero-hint">{{ originText }}。置零只改变相对读数，纸带位置和实际距离不变。</p>

      <div class="control-row">
        <div class="ctl-group">
          <span class="ctl-label">内置样例</span>
          <button class="sample" :disabled="controlsDisabled" @click="sampleCarry">
            样例① 跨过两位连着进位（99 → 111）
          </button>
          <button class="sample" :disabled="controlsDisabled" @click="sampleBorrow">
            样例② 倒拉到起点之前（5.4 → −2.6）
          </button>
        </div>
      </div>
    </section>

    <!-- 纸带 -->
    <section class="card">
      <h2 class="card-title">纸带（可横向拖动；记号 A/B/C 固定在纸带上）</h2>
      <TapeStrip
        :pos="store.pos.value"
        :scale="scale"
        :last-passed-tick="lastPassedTick"
        :disabled="controlsDisabled"
        @drag-start="onDragStart"
        @drag="onDrag"
        @drag-end="onDragEnd"
        @zero-at-mark="zeroAtMark"
      />
      <p class="hint">
        红色三角是固定的读数指针；绿色高亮刻度是当前读数已过的上一个整格。
        切换粗细刻度或读数方式时，纸带和记号都停在实际位置不动。
      </p>
    </section>

    <!-- 读数与记录 -->
    <div class="bottom-grid">
      <ReadoutPanel
        :abs-pos="store.pos.value"
        :rel-value="store.relValue.value"
        :origin="store.origin.value"
        :read-mode="readMode"
      />
      <LogPanel :logs="store.logs.value" />
    </div>
  </div>
</template>

<style scoped>
.page {
  max-width: 1180px;
  margin: 0 auto;
  padding: 24px 20px 48px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.page-head h1 {
  margin: 0 0 6px;
  font-size: 22px;
  color: #2f2a22;
}
.subtitle {
  margin: 0;
  font-size: 13px;
  color: #6b6455;
  line-height: 1.6;
}
.card {
  background: #fffdf6;
  border: 1px solid #d8d1bd;
  border-radius: 12px;
  padding: 16px;
}
.card-title {
  margin: 0 0 10px;
  font-size: 13px;
  color: #8a8170;
  font-weight: 700;
}
.wheels-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.wheels {
  display: flex;
  gap: 26px;
  align-items: flex-start;
}
.hint {
  font-size: 12px;
  color: #8a8170;
  line-height: 1.6;
  margin: 0;
}
.hint kbd {
  background: #efe9d9;
  border: 1px solid #c9c2ae;
  border-bottom-width: 2px;
  border-radius: 4px;
  padding: 0 5px;
  font-size: 11px;
  font-family: ui-monospace, monospace;
}
.controls-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.control-row {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
}
.ctl-group {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ctl-label {
  font-size: 12px;
  font-weight: 700;
  color: #6b6455;
}
button {
  font-size: 12px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid #b3aa94;
  background: #faf6ea;
  color: #3d3830;
  cursor: pointer;
}
button:hover:not(:disabled) {
  background: #fff;
  border-color: #8a8170;
}
button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
button.primary {
  background: #2a9d8f;
  border-color: #21867a;
  color: #fff;
}
button.primary:hover:not(:disabled) {
  background: #21867a;
}
button.sample {
  border-color: #c08a3e;
  color: #9c6b24;
  background: #fdf4e3;
}
.mark-btn {
  border-width: 1.5px;
  background: #fffdf6;
  font-weight: 600;
}
input[type='number'] {
  width: 130px;
  padding: 6px 10px;
  font-size: 13px;
  border: 1px solid #b3aa94;
  border-radius: 8px;
  background: #fff;
}
input:disabled {
  opacity: 0.45;
}
.segmented {
  display: inline-flex;
  border: 1px solid #b3aa94;
  border-radius: 8px;
  overflow: hidden;
}
.segmented button {
  border: none;
  border-radius: 0;
  margin: 0;
}
.segmented button.on {
  background: #4a7ba6;
  color: #fff;
}
.zero-hint {
  margin-top: -4px;
}
.bottom-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}
@media (max-width: 900px) {
  .bottom-grid {
    grid-template-columns: 1fr;
  }
}
</style>

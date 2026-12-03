<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { MARKS } from '../lib/useCounter';
import { round3 } from '../lib/counter';

const props = defineProps<{
  /** 指针处当前的实际纸带坐标。 */
  pos: number;
  /** fine: 1cm 一大格、1mm 小格;coarse: 10cm 一大格。 */
  scale: 'fine' | 'coarse';
  /** 最近经过的整格刻度(相对读数),用于高亮。 */
  lastPassedTick: number;
  disabled: boolean;
}>();

const emit = defineEmits<{
  (e: 'drag-start'): void;
  (e: 'drag', deltaCm: number): void;
  (e: 'drag-end'): void;
  (e: 'zero-at-mark', mark: { id: string; coord: number }): void;
}>();

const hostEl = ref<HTMLDivElement | null>(null);
const width = ref(900);
let ro: ResizeObserver | null = null;

/** 纸带不随刻度模式缩放,固定 38px/格,切换粗细只改刻线密度。 */
const pxPerCm = 38;
const TAPE_H = 78;

/** 纸带坐标 c 对应的屏幕 x(指针恒在视口中央)。 */
function xOf(c: number): number {
  return width.value / 2 + (c - props.pos) * pxPerCm;
}

const view = computed(() => {
  const half = width.value / 2 / pxPerCm + 1;
  const lo = Math.ceil(props.pos - half);
  const hi = Math.floor(props.pos + half);
  const ticks: { c: number; major: boolean; label: string }[] = [];
  if (props.scale === 'fine') {
    // 细刻度:每 0.1 格一条小刻线,整格处为大刻线并标数字
    for (let i = lo * 10; i <= hi * 10; i++) {
      const c = i / 10;
      const major = i % 10 === 0;
      ticks.push({ c, major, label: major ? String(c) : '' });
    }
  } else {
    // 粗刻度:每 10 格一条大刻线并标数字,整格处只留小刻线
    for (let c = lo; c <= hi; c++) {
      const major = c % 10 === 0;
      ticks.push({ c, major, label: major ? `${c}` : '' });
    }
  }
  return ticks;
});

const dragging = ref(false);
let lastX = 0;

function onPointerDown(ev: PointerEvent) {
  if (props.disabled) return;
  dragging.value = true;
  lastX = ev.clientX;
  (ev.currentTarget as Element).setPointerCapture(ev.pointerId);
  emit('drag-start');
}

function onPointerMove(ev: PointerEvent) {
  if (!dragging.value) return;
  const dx = ev.clientX - lastX;
  lastX = ev.clientX;
  // 向右拖 = 纸带向右走 = 指针处坐标减小(倒拉)
  emit('drag', round3(-dx / pxPerCm));
}

function onPointerUp(ev: PointerEvent) {
  if (!dragging.value) return;
  dragging.value = false;
  (ev.currentTarget as Element).releasePointerCapture(ev.pointerId);
  emit('drag-end');
}

onMounted(() => {
  if (hostEl.value) {
    ro = new ResizeObserver((entries) => {
      width.value = entries[0].contentRect.width;
    });
    ro.observe(hostEl.value);
    width.value = hostEl.value.clientWidth;
  }
});

onBeforeUnmount(() => ro?.disconnect());
</script>

<template>
  <div ref="hostEl" class="tape-host">
    <div class="tape-scroll" :class="{ dim: disabled }">
      <!-- 固定记号层 -->
      <div
        v-for="m in MARKS"
        :key="m.id"
        class="mark"
        :style="{ left: `${xOf(m.coord)}px` }"
      >
        <div class="mark-flag" :style="{ borderColor: m.color, color: m.color }">
          <span class="mark-name">记号 {{ m.id }} · {{ m.coord }}</span>
          <button
            class="mark-zero"
            :disabled="disabled"
            title="把当前读数在此记号处设为零"
            @click.stop="emit('zero-at-mark', { id: m.id, coord: m.coord })"
          >
            置零
          </button>
        </div>
        <div class="mark-line" :style="{ background: m.color, height: `${TAPE_H}px` }"></div>
      </div>

      <!-- 刻度层 -->
      <svg class="tape-svg" :width="width" :height="TAPE_H">
        <line
          v-for="(t, i) in view"
          :key="i"
          :x1="xOf(t.c)"
          :x2="xOf(t.c)"
          :y1="t.major ? 18 : 34"
          :y2="TAPE_H - 10"
          :stroke="Math.abs(t.c - lastPassedTick) < 0.001 && t.major ? '#2a9d8f' : '#7d7565'"
          :stroke-width="t.major ? 1.6 : 0.8"
        />
        <text
          v-for="(t, i) in view.filter((q) => q.label !== '')"
          :key="`l${i}`"
          :x="xOf(t.c)"
          y="14"
          text-anchor="middle"
          font-size="10"
          font-family="ui-monospace, monospace"
          fill="#6b6455"
        >{{ t.label }}</text>
      </svg>

      <!-- 拖动层 -->
      <div
        class="drag-layer"
        :style="{ height: `${TAPE_H}px`, cursor: disabled ? 'not-allowed' : 'grab' }"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      ></div>
    </div>

    <!-- 固定读数指针(不随纸带移动) -->
    <div class="fixed-pointer">
      <div class="pointer-head">▲</div>
      <div class="pointer-line"></div>
      <div class="pointer-name">读数指针</div>
    </div>
  </div>
</template>

<style scoped>
.tape-host {
  position: relative;
  width: 100%;
}
.tape-scroll {
  position: relative;
  height: 134px;
  overflow: hidden;
  border: 1px solid #c9c2ae;
  border-radius: 10px;
  background:
    repeating-linear-gradient(
      0deg,
      #f6f1e2 0px,
      #f6f1e2 6px,
      #f1ebda 6px,
      #f1ebda 12px
    );
  touch-action: none;
}
.tape-scroll.dim {
  opacity: 0.6;
}
.tape-svg {
  position: absolute;
  left: 0;
  top: 0;
}
.drag-layer {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  z-index: 4;
}
.mark {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: center;
  /* 标记容器本身不拦截拖动,只有置零按钮接收点击 */
  pointer-events: none;
}
.mark-flag {
  height: 56px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  font-size: 10px;
  font-weight: 700;
}
.mark-name {
  white-space: nowrap;
  background: rgba(255, 252, 240, 0.9);
  border-radius: 4px;
  padding: 0 4px;
}
.mark-zero {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid currentColor;
  background: rgba(255, 252, 240, 0.95);
  color: inherit;
  cursor: pointer;
  pointer-events: auto;
}
.mark-zero:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.mark-line {
  width: 2.5px;
  opacity: 0.85;
}
.fixed-pointer {
  position: absolute;
  left: 50%;
  top: 0;
  transform: translateX(-50%);
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  pointer-events: none;
}
.pointer-head {
  color: #c0392b;
  font-size: 14px;
  line-height: 1;
}
.pointer-line {
  width: 2px;
  height: 118px;
  background: #c0392b;
  opacity: 0.85;
}
.pointer-name {
  position: absolute;
  top: 118px;
  font-size: 10px;
  color: #c0392b;
  white-space: nowrap;
}
</style>

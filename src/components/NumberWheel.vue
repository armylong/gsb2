<script setup lang="ts">
import { computed, ref } from 'vue';
import { wheelAngle } from '../lib/counter';

const props = defineProps<{
  value: number;
  place: number; // 0 个位 / 1 十位 / 2 百位
  label: string;
  sign: -1 | 0 | 1;
  draggable: boolean;
  disabled: boolean;
}>();

const emit = defineEmits<{
  (e: 'nudge', delta: number): void;
  (e: 'drag-start'): void;
  (e: 'drag', delta: number): void;
  (e: 'drag-end'): void;
}>();

const R = 46;
const digits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const angle = computed(() => wheelAngle(props.value, props.place));

const dragging = ref(false);
let startY = 0;
let accumulated = 0;

function onPointerDown(ev: PointerEvent) {
  if (!props.draggable || props.disabled) return;
  dragging.value = true;
  startY = ev.clientY;
  accumulated = 0;
  (ev.currentTarget as Element).setPointerCapture(ev.pointerId);
  emit('drag-start');
}

function onPointerMove(ev: PointerEvent) {
  if (!dragging.value) return;
  // 主轮:向下拖 = 正向(数值增大);该位每 36px 对应一个该位单位。
  const unitPx = 36 * Math.pow(10, props.place);
  const next = (startY - ev.clientY) / unitPx;
  emit('drag', next - accumulated);
  accumulated = next;
}

function onPointerUp(ev: PointerEvent) {
  if (!dragging.value) return;
  dragging.value = false;
  (ev.currentTarget as Element).releasePointerCapture(ev.pointerId);
  emit('drag-end');
}

function nudge(ev: MouseEvent, delta: number) {
  ev.stopPropagation();
  if (props.disabled) return;
  emit('nudge', delta);
}
</script>

<template>
  <div class="wheel-col">
    <div class="wheel-label">{{ label }}</div>
    <div
      class="wheel"
      :class="{ interactive: draggable && !disabled, dim: disabled }"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
    >
      <svg viewBox="0 0 120 120" width="120" height="120" aria-label="数字轮">
        <defs>
          <radialGradient id="rim" cx="50%" cy="42%" r="65%">
            <stop offset="0%" stop-color="#fdfdf8" />
            <stop offset="75%" stop-color="#e8e4d6" />
            <stop offset="100%" stop-color="#c9c2ae" />
          </radialGradient>
        </defs>
        <circle cx="60" cy="60" :r="R + 10" fill="url(#rim)" stroke="#8a8170" stroke-width="2" />
        <g :transform="`rotate(${angle} 60 60)`">
          <g v-for="d in digits" :key="d">
            <g :transform="`rotate(${-36 * d} 60 60)`">
              <line x1="60" y1="6" x2="60" y2="15" stroke="#6b6455" stroke-width="2" />
              <g :transform="`rotate(${36 * d - angle} 60 22)`">
                <text
                  x="60"
                  y="22"
                  dominant-baseline="central"
                  text-anchor="middle"
                  font-size="15"
                  font-family="ui-monospace, monospace"
                  fill="#3d3830"
                >{{ d }}</text>
              </g>
            </g>
          </g>
        </g>
        <circle cx="60" cy="60" r="10" fill="#efe9d9" stroke="#8a8170" stroke-width="1.5" />
        <!-- 读数指针 -->
        <polygon points="60,2 54,14 66,14" fill="#c0392b" stroke="#7d241a" stroke-width="1" />
      </svg>
      <button
        v-if="draggable"
        class="wheel-btn up"
        :disabled="disabled"
        title="小步 +0.1"
        @click="nudge($event, 0.1)"
      >▲</button>
      <button
        v-if="draggable"
        class="wheel-btn down"
        :disabled="disabled"
        title="小步 -0.1"
        @click="nudge($event, -0.1)"
      >▼</button>
    </div>
    <div class="wheel-sign">
      <template v-if="place === 2 && sign === -1">负号 −</template>
      <template v-else-if="place === 2">无符号</template>
      <template v-else>&nbsp;</template>
    </div>
  </div>
</template>

<style scoped>
.wheel-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.wheel-label {
  font-size: 13px;
  color: #6b6455;
  font-weight: 600;
}
.wheel {
  position: relative;
  width: 120px;
  height: 120px;
  border-radius: 50%;
  user-select: none;
  touch-action: none;
  box-shadow: 0 4px 10px rgba(60, 52, 35, 0.18);
}
.wheel.interactive {
  cursor: grab;
}
.wheel.interactive:active {
  cursor: grabbing;
}
.wheel.dim {
  opacity: 0.55;
}
.wheel-btn {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  width: 26px;
  height: 22px;
  border: 1px solid #b3aa94;
  border-radius: 6px;
  background: rgba(255, 252, 240, 0.92);
  color: #5d5646;
  font-size: 10px;
  cursor: pointer;
  padding: 0;
  line-height: 1;
}
.wheel-btn:hover:not(:disabled) {
  background: #fff;
}
.wheel-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.wheel-btn.up {
  top: -6px;
}
.wheel-btn.down {
  bottom: -6px;
}
.wheel-sign {
  font-size: 12px;
  color: #8a8170;
  height: 16px;
}
</style>

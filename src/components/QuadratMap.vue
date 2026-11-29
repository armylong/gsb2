<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Batch, BoxRect, CellPlacement, ViewRect } from '../types';
import { fitView, normalizeBox, toDataX, toDataY, toScreenX, toScreenY } from '../lib/geometry';
import { FILL, STROKE, VISUAL_LABEL, visualOf } from '../lib/visual';
import { useAppStore } from '../store';

const props = defineProps<{
  batch: Batch;
  tool: 'pan' | 'box-include' | 'box-exclude';
  width?: number;
  height?: number;
}>();

const emit = defineEmits<{
  (e: 'cell-click', cellId: string): void;
  (e: 'box-commit', box: BoxRect): void;
}>();

const store = useAppStore();
const W = props.width ?? 720;
const H = props.height ?? 460;

const view = computed<ViewRect>(() => store.viewOf(props.batch.id));
const transform = computed(() => fitView(view.value, W, H, 18));

const filter = computed(() => store.filters[props.batch.id]);
const selectedId = computed(() => store.selectedCellId.value);

const svgEl = ref<SVGSVGElement | null>(null);

function toData(clientX: number, clientY: number): { x: number; y: number } {
  const rect = svgEl.value!.getBoundingClientRect();
  const sx = ((clientX - rect.left) / rect.width) * W;
  const sy = ((clientY - rect.top) / rect.height) * H;
  const { scale, tx, ty } = transform.value;
  return { x: toDataX(sx, scale, tx), y: toDataY(sy, scale, ty) };
}

interface DragState {
  mode: 'pan' | 'box';
  startX: number;
  startY: number;
  origView: ViewRect;
  box: BoxRect | null;
}
const drag = ref<DragState | null>(null);

function onPointerDown(ev: PointerEvent): void {
  (ev.target as Element).setPointerCapture?.(ev.pointerId);
  const p = toData(ev.clientX, ev.clientY);
  if (props.tool === 'pan') {
    drag.value = { mode: 'pan', startX: p.x, startY: p.y, origView: { ...view.value }, box: null };
  } else {
    drag.value = { mode: 'box', startX: p.x, startY: p.y, origView: { ...view.value }, box: null };
  }
}

function onPointerMove(ev: PointerEvent): void {
  if (!drag.value) return;
  const p = toData(ev.clientX, ev.clientY);
  if (drag.value.mode === 'pan') {
    const v = drag.value.origView;
    const next: ViewRect = { ...v, x: v.x - (p.x - drag.value.startX), y: v.y - (p.y - drag.value.startY) };
    store.setView(props.batch.id, next);
  } else {
    drag.value.box = normalizeBox(drag.value.startX, drag.value.startY, p.x, p.y);
  }
}

function onPointerUp(): void {
  if (drag.value?.mode === 'box' && drag.value.box && (drag.value.box.w > 0.05 || drag.value.box.h > 0.05)) {
    emit('box-commit', drag.value.box);
  }
  drag.value = null;
}

function cellClick(cell: CellPlacement): void {
  emit('cell-click', cell.cellId);
}

function cellStyle(cell: CellPlacement) {
  const info = visualOf(cell, props.batch, filter.value);
  const selected = selectedId.value === cell.cellId;
  const t = transform.value;
  return {
    x: toScreenX(cell.x, t.scale, t.tx),
    y: toScreenY(cell.y, t.scale, t.ty),
    width: cell.w * t.scale,
    height: cell.h * t.scale,
    fill: FILL[info.visual],
    stroke: selected ? '#1f2a24' : STROKE[info.visual],
    'stroke-width': selected ? 2.4 : 1,
    'stroke-dasharray': cell.isNew ? '5 3' : undefined,
  };
}

const removedGhosts = computed(() =>
  Object.entries(props.batch.removed).map(([cellId, r]) => {
    const t = transform.value;
    return {
      cellId,
      x: toScreenX(r.x, t.scale, t.tx),
      y: toScreenY(r.y, t.scale, t.ty),
      w: r.w * t.scale,
      h: r.h * t.scale,
    };
  }),
);

const movedHints = computed(() =>
  props.batch.cells
    .filter((c) => c.movedFrom)
    .map((c) => {
      const t = transform.value;
      return {
        cellId: c.cellId,
        x1: toScreenX(c.movedFrom!.x + c.w / 2, t.scale, t.tx),
        y1: toScreenY(c.movedFrom!.y + c.h / 2, t.scale, t.ty),
        x2: toScreenX(c.x + c.w / 2, t.scale, t.tx),
        y2: toScreenY(c.y + c.h / 2, t.scale, t.ty),
      };
    }),
);

const boxScreen = computed(() => {
  const src = drag.value?.box ?? filter.value.box;
  if (!src) return null;
  const t = transform.value;
  return {
    x: toScreenX(src.x, t.scale, t.tx),
    y: toScreenY(src.y, t.scale, t.ty),
    w: src.w * t.scale,
    h: src.h * t.scale,
    mode: drag.value ? props.tool : filter.value.boxMode,
  };
});

function labelOf(cell: CellPlacement): string {
  const info = visualOf(cell, props.batch, filter.value);
  if (info.effectiveValue !== null) return String(info.effectiveValue);
  if (info.visual === 'unmeasured') return '—';
  if (info.visual === 'unusable') return '×';
  return '';
}

const cursor = computed(() => (props.tool === 'pan' ? 'grab' : 'crosshair'));
</script>

<template>
  <div class="map-wrap">
    <svg
      ref="svgEl"
      :viewBox="`0 0 ${W} ${H}`"
      :style="{ cursor }"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointerleave="onPointerUp"
    >
      <!-- 位移箭头:旧位置 → 新位置 -->
      <g class="moved-hints">
        <line
          v-for="m in movedHints"
          :key="`mv-${m.cellId}`"
          :x1="m.x1"
          :y1="m.y1"
          :x2="m.x2"
          :y2="m.y2"
          stroke="#9aa69c"
          stroke-width="1"
          stroke-dasharray="3 3"
          marker-end="url(#arrow)"
        />
      </g>

      <!-- 已移除格虚影 -->
      <g class="removed">
        <rect
          v-for="g in removedGhosts"
          :key="`rm-${g.cellId}`"
          :x="g.x"
          :y="g.y"
          :width="g.w"
          :height="g.h"
          fill="repeating-linear-gradient(45deg,#eef1ee,#eef1ee 4px,#e2e6e1 4px,#e2e6e1 8px)"
          fill-opacity="0.7"
          stroke="#b3bcb4"
          stroke-dasharray="2 4"
        >
          <title>{{ g.cellId }}:本批次已移出,不参与计算</title>
        </rect>
      </g>

      <!-- 在格小格 -->
      <g class="cells">
        <g v-for="cell in batch.cells" :key="cell.cellId">
          <rect
            :data-cell="cell.cellId"
            v-bind="cellStyle(cell)"
            rx="3"
            @click.stop="cellClick(cell)"
          >
            <title>
              {{ cell.cellId }} · {{ VISUAL_LABEL[visualOf(cell, batch, filter).visual] }}
            </title>
          </rect>
          <text
            :x="cellStyle(cell).x + cellStyle(cell).width / 2"
            :y="cellStyle(cell).y + cellStyle(cell).height / 2 - 2"
            text-anchor="middle"
            class="cell-value"
            @click.stop="cellClick(cell)"
          >{{ labelOf(cell) }}</text>
          <text
            :x="cellStyle(cell).x + 4"
            :y="cellStyle(cell).y + 11"
            text-anchor="start"
            class="cell-id"
            @click.stop="cellClick(cell)"
          >{{ cell.cellId.replace('Q-', '') }}</text>
        </g>
      </g>

      <!-- 框选矩形(数据坐标换算,缩放不改实际范围) -->
      <rect
        v-if="boxScreen"
        :x="boxScreen.x"
        :y="boxScreen.y"
        :width="boxScreen.w"
        :height="boxScreen.h"
        fill="none"
        :stroke="boxScreen.mode === 'box-exclude' ? '#b03a3a' : '#2f7d55'"
        stroke-width="1.6"
        stroke-dasharray="6 4"
        pointer-events="none"
      />

      <defs>
        <marker id="arrow" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto">
          <path d="M0,0 L8,4 L0,8 Z" fill="#9aa69c" />
        </marker>
      </defs>
    </svg>

    <div class="zoom-bar">
      <button class="ghost" title="放大" @click="store.zoomView(batch.id, 0.8)">＋</button>
      <button class="ghost" title="缩小" @click="store.zoomView(batch.id, 1.25)">－</button>
      <button class="ghost" @click="store.resetView(batch.id)">复位视口</button>
    </div>
  </div>
</template>

<style scoped>
.map-wrap {
  position: relative;
  width: 100%;
}
svg {
  width: 100%;
  height: auto;
  display: block;
  background:
    linear-gradient(#f0f3ef, #f0f3ef);
  border-radius: 8px;
  border: 1px solid var(--line);
  touch-action: none;
  user-select: none;
}
.cell-value {
  font-size: 12px;
  font-weight: 650;
  fill: var(--ink);
  pointer-events: none;
}
.cell-id {
  font-size: 8.5px;
  fill: var(--muted);
  pointer-events: none;
}
.zoom-bar {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: flex;
  gap: 4px;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 2px;
}
.zoom-bar button {
  padding: 2px 9px;
  font-size: 14px;
}
</style>

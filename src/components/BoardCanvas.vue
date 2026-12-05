<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { Board, Item } from '../types';
import { ARROW_VECTORS, itemBounds, pointInItem, rotatePoint } from '../core/geometry';
import { setView, registerViewport, flash, selection, setSelection, toggleSelection, effectiveSelectionIds, applyMove, applyRotate, selectBoard, selectionRect } from '../store';

const props = defineProps<{ board: Board; compact?: boolean }>();

const root = ref<HTMLDivElement | null>(null);
const boardEl = ref<HTMLDivElement | null>(null);
const dragging = ref<
  | { mode: 'pan'; startX: number; startY: number; panX: number; panY: number }
  | { mode: 'move'; startX: number; startY: number; items: { item: Item; x: number; y: number }[]; moved: boolean }
  | {
      mode: 'rotate';
      pivot: { x: number; y: number };
      startAngle: number;
      items: { item: Item; x: number; y: number; rotation: number }[];
      moved: boolean;
    }
  | null
>(null);
const hoverId = ref<string | null>(null);
const marquee = ref<{ x0: number; y0: number; x1: number; y1: number; additive: boolean } | null>(null);

const view = computed(() => props.board.view);
const transform = computed(
  () => `translate(${view.value.panX}px, ${view.value.panY}px) scale(${view.value.scale})`,
);
// 1 mm at the current zoom, used to keep handles and guide labels legible
// when a 6 m wall is shown at ~10%.
const inv = computed(() => 1 / view.value.scale);
const svgWidth = computed(() => props.board.width);
const svgHeight = computed(() => props.board.height);

const selectedHere = computed(() => {
  if (selection.boardId !== props.board.id) return new Set<string>();
  return new Set(effectiveSelectionIds());
});

const active = computed(() => props.board.id === (selection.boardId ?? ''));

function mmFromEvent(e: PointerEvent | MouseEvent): { x: number; y: number } {
  const rect = boardEl.value!.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) / view.value.scale,
    y: (e.clientY - rect.top) / view.value.scale,
  };
}

function onItemPointerDown(e: PointerEvent, item: Item): void {
  if (e.button !== 0) return;
  e.stopPropagation();
  selectBoard(props.board.id);
  const additive = e.shiftKey || e.metaKey || e.ctrlKey;
  // Alt-click drills into one member of a group so it can be inspected on its own.
  const drill = e.altKey;
  if (additive) {
    toggleSelection(props.board.id, item.id, true, drill);
    return;
  }
  if (!selectedHere.value.has(item.id) || selection.drill !== drill) {
    setSelection(props.board.id, [item.id], drill);
  }
  const ids = new Set(effectiveSelectionIds());
  const dragged = props.board.items.filter((i) => ids.has(i.id));
  dragging.value = {
    mode: 'move',
    startX: e.clientX,
    startY: e.clientY,
    items: dragged.map((i) => ({ item: i, x: i.x, y: i.y })),
    moved: false,
  };
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}

function onRotatePointerDown(e: PointerEvent): void {
  if (e.button !== 0) return;
  e.stopPropagation();
  const ids = new Set(effectiveSelectionIds());
  const items = props.board.items.filter((i) => ids.has(i.id));
  if (!items.length) return;
  const sel = selectionRect.value;
  if (!sel) return;
  const pivot = { x: sel.x + sel.w / 2, y: sel.y + sel.h / 2 };
  const p = mmFromEvent(e);
  const startAngle = Math.atan2(p.y - pivot.y, p.x - pivot.x);
  dragging.value = {
    mode: 'rotate',
    pivot,
    startAngle,
    items: items.map((i) => ({ item: i, x: i.x, y: i.y, rotation: i.rotation })),
    moved: false,
  };
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}

function onBoardPointerDown(e: PointerEvent): void {
  if (e.button === 1 || e.button === 2) {
    startPan(e);
    return;
  }
  if (e.button !== 0) return;
  const target = e.target as HTMLElement;
  if (target.dataset.guide) return;
  const p = mmFromEvent(e);
  const additive = e.shiftKey || e.metaKey || e.ctrlKey;
  const hit = [...props.board.items].reverse().find((i) => pointInItem(i, p, 0));
  if (!hit) {
    if (!additive) {
      if (selection.boardId === props.board.id) selection.ids = [];
      else {
        selection.boardId = props.board.id;
        selection.ids = [];
      }
    }
    marquee.value = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, additive };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }
}

function startPan(e: PointerEvent): void {
  e.preventDefault();
  e.stopPropagation();
  dragging.value = {
    mode: 'pan',
    startX: e.clientX,
    startY: e.clientY,
    panX: view.value.panX,
    panY: view.value.panY,
  };
  window.addEventListener('pointermove', onWindowMove);
  window.addEventListener('pointerup', onWindowUp, { once: true });
}

function onPointerMove(e: PointerEvent): void {
  const d = dragging.value;
  if (!d) {
    if (marquee.value) {
      const p = mmFromEvent(e);
      marquee.value.x1 = p.x;
      marquee.value.y1 = p.y;
    }
    return;
  }
  if (d.mode === 'pan') {
    setView(props.board.id, {
      panX: d.panX + (e.clientX - d.startX),
      panY: d.panY + (e.clientY - d.startY),
    });
    return;
  }
  if (d.mode === 'move') {
    const dx = (e.clientX - d.startX) / view.value.scale;
    const dy = (e.clientY - d.startY) / view.value.scale;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) d.moved = true;
    let snapX = Math.round(dx);
    let snapY = Math.round(dy);
    const bounds = d.items.length === 1 ? itemBounds({ ...d.items[0].item, x: d.items[0].x, y: d.items[0].y }) : null;
    if (bounds) {
      for (const g of props.board.verticalGuides) {
        const targets = [bounds.x, bounds.x + bounds.w / 2, bounds.x + bounds.w];
        if (targets.some((t) => Math.abs(t + dx - g.position) < 8)) {
          const anchor = targets.reduce((best, t) =>
            Math.abs(t + dx - g.position) < Math.abs(best + dx - g.position) ? t : best, targets[0]);
          snapX = g.position - anchor;
          break;
        }
      }
      for (const g of props.board.horizontalGuides) {
        const targets = [bounds.y, bounds.y + bounds.h / 2, bounds.y + bounds.h];
        if (targets.some((t) => Math.abs(t + dy - g.position) < 8)) {
          const anchor = targets.reduce((best, t) =>
            Math.abs(t + dy - g.position) < Math.abs(best + dy - g.position) ? t : best, targets[0]);
          snapY = g.position - anchor;
          break;
        }
      }
    }
    for (const entry of d.items) {
      entry.item.x = Math.round(entry.x + snapX);
      entry.item.y = Math.round(entry.y + snapY);
    }
    return;
  }
  if (d.mode === 'rotate') {
    const p = mmFromEvent(e);
    const angle = Math.atan2(p.y - d.pivot.y, p.x - d.pivot.x);
    let delta = ((angle - d.startAngle) * 180) / Math.PI;
    if (e.shiftKey) {
      const abs = (d.items[0].rotation + delta + 360) % 360;
      const snapped = Math.round(abs / 15) * 15;
      delta = ((snapped - d.items[0].rotation + 360) % 360);
      if (delta > 180) delta -= 360;
    }
    d.moved = d.moved || Math.abs(delta) > 0.2;
    for (const entry of d.items) {
      const rotated = rotatePoint(entry.x, entry.y, d.pivot.x, d.pivot.y, delta);
      entry.item.x = Math.round(rotated.x);
      entry.item.y = Math.round(rotated.y);
      entry.item.rotation = Math.round(((entry.rotation + delta + 360) % 360) * 10) / 10;
    }
  }
}

function onWindowMove(e: PointerEvent): void {
  onPointerMove(e);
}

function endDrag(): void {
  const d = dragging.value;
  dragging.value = null;
  window.removeEventListener('pointermove', onWindowMove);
  if (!d) return;
  if (d.mode === 'pan') return;
  if (!d.moved) {
    // Treat as a click: selection already handled by pointerdown.
    return;
  }
  const itemIds = d.items.map((x) => x.item.id);
  if (d.mode === 'move') {
    applyMove(
      props.board.id,
      d.items
        .filter((x) => x.item.x !== x.x || x.item.y !== x.y)
        .map((x) => ({ id: x.item.id, before: { x: x.x, y: x.y }, after: { x: x.item.x, y: x.item.y } })),
    );
  } else {
    // Rotation around the selection pivot moves centres too; commit both in one op.
    applyRotate(
      props.board.id,
      d.items
        .filter((x) => x.item.rotation !== x.rotation || x.item.x !== x.x || x.item.y !== x.y)
        .map((x) => ({
          id: x.item.id,
          before: x.rotation,
          after: x.item.rotation,
          beforePos: { x: x.x, y: x.y },
          afterPos: { x: x.item.x, y: x.item.y },
        })),
    );
  }
  void itemIds;
}

function onWindowUp(): void {
  endDrag();
}

function onPointerUp(): void {
  if (marquee.value) {
    const m = marquee.value;
    const x0 = Math.min(m.x0, m.x1);
    const y0 = Math.min(m.y0, m.y1);
    const x1 = Math.max(m.x0, m.x1);
    const y1 = Math.max(m.y0, m.y1);
    const inside = props.board.items
      .filter((i) => {
        const b = itemBounds(i);
        return b.x >= x0 && b.y >= y0 && b.x + b.w <= x1 && b.y + b.h <= y1;
      })
      .map((i) => i.id);
    if (inside.length) {
      selectBoard(props.board.id);
      if (m.additive) {
        const current = new Set(effectiveSelectionIds());
        inside.forEach((id) => current.add(id));
        setSelection(props.board.id, [...current], selection.drill);
      } else {
        setSelection(props.board.id, inside, false);
      }
    }
    marquee.value = null;
  }
  endDrag();
}

function wheel(e: WheelEvent): void {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  if (!root.value) return;
  const rect = root.value.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
  const newScale = Math.max(0.02, Math.min(0.6, view.value.scale * factor));
  const bx = (mx - view.value.panX) / view.value.scale;
  const by = (my - view.value.panY) / view.value.scale;
  setView(props.board.id, {
    scale: Math.round(newScale * 1000) / 1000,
    panX: Math.round(mx - bx * newScale),
    panY: Math.round(my - by * newScale),
  });
}

function zoomBy(factor: number): void {
  if (!root.value) return;
  const rect = root.value.getBoundingClientRect();
  const mx = rect.width / 2;
  const my = rect.height / 2;
  const newScale = Math.max(0.02, Math.min(0.6, view.value.scale * factor));
  const bx = (mx - view.value.panX) / view.value.scale;
  const by = (my - view.value.panY) / view.value.scale;
  setView(props.board.id, {
    scale: Math.round(newScale * 1000) / 1000,
    panX: Math.round(mx - bx * newScale),
    panY: Math.round(my - by * newScale),
  });
}

function fitBoard(): void {
  if (!root.value) return;
  const rect = root.value.getBoundingClientRect();
  const pad = 40;
  const scale = Math.min((rect.width - pad) / props.board.width, (rect.height - pad) / props.board.height);
  const s = Math.round(Math.max(0.02, Math.min(0.6, scale)) * 1000) / 1000;
  setView(props.board.id, {
    scale: s,
    panX: Math.round((rect.width - props.board.width * s) / 2),
    panY: Math.round((rect.height - props.board.height * s) / 2),
  });
}

function measureViewport(): void {
  if (!root.value) return;
  const rect = root.value.getBoundingClientRect();
  registerViewport(props.board.id, rect.width, rect.height);
}

let ro: ResizeObserver | null = null;

onMounted(() => {
  measureViewport();
  ro = new ResizeObserver(() => measureViewport());
  if (root.value) ro.observe(root.value);
});

onBeforeUnmount(() => {
  ro?.disconnect();
  window.removeEventListener('pointermove', onWindowMove);
});


const boardFlash = computed(() => flash.value[props.board.id]);
const flashNonce = computed(() => boardFlash.value?.nonce ?? 0);

function isFlashing(item: Item): boolean {
  const f = boardFlash.value;
  if (!f?.ids.length) return false;
  return f.ids.includes(item.id);
}

function itemStyle(item: Item): Record<string, string> {
  return {
    left: `${item.x}px`,
    top: `${item.y}px`,
    width: `${item.w}px`,
    height: `${item.h}px`,
    transform: `translate(-50%, -50%) rotate(${item.rotation}deg)`,
    color: item.color,
    zIndex: String(props.board.items.indexOf(item) + 1),
  };
}

function arrowPath(item: Item): string {
  const v = ARROW_VECTORS[item.direction];
  const hw = item.w / 2;
  const hh = item.h / 2;
  const tail = 0.35;
  const head = 0.95;
  // Build in local rotated space.
  const horizontal = v.x !== 0;
  const sign = horizontal ? v.x : v.y;
  const len = horizontal ? hw : hh;
  const thick = horizontal ? hh : hw;
  const tipX = horizontal ? sign * len : 0;
  const tipY = horizontal ? 0 : sign * len;
  const baseX = horizontal ? -sign * len : 0;
  const baseY = horizontal ? 0 : -sign * len;
  const neckX = horizontal ? sign * len * tail : 0;
  const neckY = horizontal ? 0 : sign * len * tail;
  const w1 = horizontal ? 0 : thick * 0.55;
  const w2 = horizontal ? thick * 0.55 : 0;
  const headX = horizontal ? sign * len * head : 0;
  const headY = horizontal ? 0 : sign * len * head;
  const p = (x: number, y: number) => `${(x + hw).toFixed(1)},${(y + hh).toFixed(1)}`;
  return [
    p(baseX, baseY),
    p(neckX - w1, neckY - w2),
    p(headX - (horizontal ? 0 : thick * 0.9), headY - (horizontal ? thick * 0.9 : 0)),
    p(tipX, tipY),
    p(headX + (horizontal ? 0 : thick * 0.9), headY + (horizontal ? thick * 0.9 : 0)),
    p(neckX + w1, neckY + w2),
    p(baseX, baseY),
  ].join(' ');
}

function selectionOutline(): { x: number; y: number; w: number; h: number } | null {
  return selectionRect.value;
}

function isSelected(item: Item): boolean {
  return selectedHere.value.has(item.id);
}

const rotationHandle = computed(() => {
  const sel = selectionRect.value;
  if (!sel) return null;
  return { x: sel.x + sel.w / 2, y: sel.y - 40 / view.value.scale };
});

function hitCanvas(e: PointerEvent): void {
  onBoardPointerDown(e);
}

defineExpose({ fitBoard });
</script>

<template>
  <div
    ref="root"
    class="canvas-root"
    :class="{ active }"
    :data-flash="flashNonce"
    @wheel="wheel"
    @pointerdown="hitCanvas"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @contextmenu.prevent
  >
    <div class="canvas-toolbar">
      <button class="mini" title="缩小" @pointerdown.stop @click.stop="zoomBy(0.85)">−</button>
      <span class="zoom-label">{{ Math.round(view.scale * 100 * 10) / 10 }}%</span>
      <button class="mini" title="放大" @pointerdown.stop @click.stop="zoomBy(1.18)">＋</button>
      <button class="mini wide" title="适配整板" @pointerdown.stop @click.stop="fitBoard">适配</button>
    </div>
    <div ref="boardEl" class="board-plane" :style="{ transform }" @pointerdown.stop="hitCanvas">
      <div class="board-sheet" :style="{ width: svgWidth + 'px', height: svgHeight + 'px', '--inv': inv }">
        <div class="board-hatch" />
        <div
          v-for="g in board.verticalGuides"
          :key="g.id"
          class="guide v"
          :style="{ left: g.position + 'px' }"
          :data-guide="g.id"
          @pointerdown.stop
        >
          <span class="guide-tag">{{ g.label }}</span>
        </div>
        <div
          v-for="g in board.horizontalGuides"
          :key="g.id"
          class="guide h"
          :style="{ top: g.position + 'px' }"
          :data-guide="g.id"
          @pointerdown.stop
        >
          <span class="guide-tag">{{ g.label }}</span>
        </div>

        <div
          v-for="item in board.items"
          :key="item.id"
          class="item"
          :class="{
            selected: isSelected(item),
            hovered: hoverId === item.id,
            flash: isFlashing(item),
            arrowed: item.kind === 'arrow',
          }"
          :style="itemStyle(item)"
          @pointerdown="onItemPointerDown($event, item)"
          @pointerenter="hoverId = item.id"
          @pointerleave="hoverId = null"
        >
          <div v-if="item.kind === 'text'" class="letter" :style="{ fontSize: item.fontSize + 'px' }">
            {{ item.text }}
          </div>
          <svg v-else class="arrow" :viewBox="`0 0 ${item.w} ${item.h}`" preserveAspectRatio="none">
            <polygon :points="arrowPath(item)" :fill="item.color" />
          </svg>
          <div v-if="item.groupId && (isSelected(item) || hoverId === item.id)" class="group-tick" />
        </div>

        <div
          v-if="active && selectionOutline()"
          class="selection-box"
          :style="{
            left: selectionOutline()!.x + 'px',
            top: selectionOutline()!.y + 'px',
            width: selectionOutline()!.w + 'px',
            height: selectionOutline()!.h + 'px',
          }"
        >
          <div class="sel-label">{{ selectedHere.size }} 件</div>
        </div>
        <div
          v-if="active && rotationHandle"
          class="rotate-handle"
          :style="{ left: rotationHandle.x + 'px', top: rotationHandle.y + 'px' }"
          title="拖动旋转（按住 Shift 以 15° 吸附）"
          @pointerdown.stop="onRotatePointerDown($event)"
        >
          ⟳
        </div>

        <div
          v-if="marquee"
          class="marquee"
          :style="{
            left: Math.min(marquee.x0, marquee.x1) + 'px',
            top: Math.min(marquee.y0, marquee.y1) + 'px',
            width: Math.abs(marquee.x1 - marquee.x0) + 'px',
            height: Math.abs(marquee.y1 - marquee.y0) + 'px',
          }"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.canvas-root {
  position: relative;
  overflow: hidden;
  background: #eef1f4;
  touch-action: none;
  cursor: default;
  user-select: none;
}
.canvas-root.active {
  box-shadow: inset 0 0 0 2px #1f6feb55;
}
.canvas-toolbar {
  position: absolute;
  right: 10px;
  top: 10px;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 4px;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid #d5dbe1;
  border-radius: 8px;
  padding: 4px 6px;
  font-size: 12px;
}
.mini {
  border: 1px solid #cbd3da;
  background: #fff;
  border-radius: 5px;
  width: 24px;
  height: 22px;
  cursor: pointer;
  line-height: 1;
}
.mini.wide {
  width: auto;
  padding: 0 8px;
}
.zoom-label {
  min-width: 44px;
  text-align: center;
  color: #5b6570;
  font-variant-numeric: tabular-nums;
}
.board-plane {
  transform-origin: 0 0;
  position: absolute;
  left: 0;
  top: 0;
  will-change: transform;
}
.board-sheet {
  position: relative;
  background: #fbfaf7;
  box-shadow: 0 10px 40px rgba(31, 45, 61, 0.18);
  border: 2px solid #e3ded3;
}
.board-hatch {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(90deg, rgba(120, 110, 95, 0.05) 1px, transparent 1px),
    linear-gradient(rgba(120, 110, 95, 0.05) 1px, transparent 1px);
  background-size: 500px 500px;
  pointer-events: none;
}
.guide {
  position: absolute;
  background: rgba(181, 71, 27, 0.28);
  pointer-events: none;
}
.guide.v {
  top: 0;
  bottom: 0;
  width: calc(2px * var(--inv, 1));
  transform: translateX(calc(-1px * var(--inv, 1)));
}
.guide.h {
  left: 0;
  right: 0;
  height: calc(2px * var(--inv, 1));
  transform: translateY(calc(-1px * var(--inv, 1)));
}
.guide-tag {
  position: absolute;
  font-size: calc(10px * var(--inv, 1));
  color: #8a5a3b;
  background: #fff8f0;
  padding: calc(2px * var(--inv, 1)) calc(5px * var(--inv, 1));
  border-radius: calc(3px * var(--inv, 1));
  white-space: nowrap;
  line-height: 1.3;
}
.guide.v .guide-tag {
  top: calc(8px * var(--inv, 1));
  left: calc(4px * var(--inv, 1));
}
.guide.h .guide-tag {
  left: calc(8px * var(--inv, 1));
  top: calc(4px * var(--inv, 1));
}
.item {
  position: absolute;
  transform-origin: center center;
  cursor: grab;
  will-change: transform;
}
.item .letter {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: 'Songti SC', 'STSong', 'SimSun', serif;
  font-weight: 700;
  border: 1px dashed transparent;
  border-radius: 8px;
  line-height: 1;
}
.item.arrowed {
  opacity: 0.95;
}
.item.selected .letter {
  border-color: #1f6feb;
  background: rgba(31, 111, 235, 0.07);
}
.item.hovered .letter {
  border-color: rgba(31, 111, 235, 0.55);
}
.item .letter {
  border-width: calc(1px * var(--inv, 1));
}
.item.flash .letter {
  animation: flashPulse 1.1s ease-out 2;
}
.item.flash .arrow {
  animation: flashPulse 1.1s ease-out 2;
}
@keyframes flashPulse {
  0% {
    filter: drop-shadow(0 0 0 rgba(31, 111, 235, 0));
  }
  30% {
    filter: drop-shadow(0 0 14px rgba(31, 111, 235, 0.85));
  }
  100% {
    filter: drop-shadow(0 0 0 rgba(31, 111, 235, 0));
  }
}
.arrow {
  width: 100%;
  height: 100%;
  display: block;
}
.group-tick {
  position: absolute;
  right: calc(-2px * var(--inv, 1));
  top: calc(-2px * var(--inv, 1));
  width: calc(6px * var(--inv, 1));
  height: calc(6px * var(--inv, 1));
  border-radius: 50%;
  background: #b08a3e;
  box-shadow: 0 0 0 calc(1px * var(--inv, 1)) #fff;
}
.selection-box {
  position: absolute;
  border: calc(1.5px * var(--inv, 1)) dashed #1f6feb;
  pointer-events: none;
  z-index: 500;
}
.sel-label {
  position: absolute;
  right: 0;
  bottom: calc(-22px * var(--inv, 1));
  background: #1f6feb;
  color: #fff;
  font-size: calc(11px * var(--inv, 1));
  padding: calc(1px * var(--inv, 1)) calc(6px * var(--inv, 1));
  border-radius: calc(4px * var(--inv, 1));
  white-space: nowrap;
}
.rotate-handle {
  position: absolute;
  width: calc(34px * var(--inv, 1));
  height: calc(34px * var(--inv, 1));
  border-radius: 50%;
  background: #fff;
  border: calc(1.5px * var(--inv, 1)) solid #1f6feb;
  color: #1f6feb;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: calc(18px * var(--inv, 1));
  cursor: grab;
  z-index: 600;
  transform: translate(-50%, -50%);
}
.rotate-handle::after {
  content: '';
  position: absolute;
  left: 50%;
  top: 100%;
  width: calc(1.5px * var(--inv, 1));
  height: calc(40px * var(--inv, 1));
  background: #1f6feb88;
}
.marquee {
  position: absolute;
  border: calc(1px * var(--inv, 1)) solid #1f6feb;
  background: rgba(31, 111, 235, 0.1);
  pointer-events: none;
  z-index: 400;
}
</style>

<template>
  <svg
    ref="svgEl"
    class="sheet-svg"
    :width="(sheet.w + PAD_X * 2) * scale"
    :height="(sheet.h + PAD_Y * 2) * scale"
    :viewBox="`${-PAD_X} ${-PAD_Y} ${sheet.w + PAD_X * 2} ${sheet.h + PAD_Y * 2}`"
    @pointermove="onPointerMove"
    @pointerleave="onPointerLeave"
  >
    <!-- 真实尺寸标注 -->
    <g class="dimensions">
      <line class="dim-line" :x1="0" :y1="-12" :x2="sheet.w" :y2="-12" />
      <line class="dim-line" x1="0" :y1="-15" x2="0" :y2="-9" />
      <line class="dim-line" :x1="sheet.w" :y1="-15" :x2="sheet.w" :y2="-9" />
      <text class="dim-text" :x="sheet.w / 2" :y="-15">{{ sheet.w }} mm</text>
      <line class="dim-line" :x1="-12" :y1="0" :x2="-12" :y2="sheet.h" />
      <line class="dim-line" :x1="-15" :y1="0" :x2="-9" :y2="0" />
      <line class="dim-line" :x1="-15" :y1="sheet.h" :x2="-9" :y2="sheet.h" />
      <text
        class="dim-text"
        :transform="`translate(${-16},${sheet.h / 2}) rotate(-90)`"
      >{{ sheet.h }} mm</text>
    </g>

    <!-- 板外框 -->
    <rect x="0" y="0" :width="sheet.w" :height="sheet.h" fill="transparent" stroke="#8d7f63" stroke-width="1.2" />

    <!-- 缺口 / 裁空区 -->
    <g v-for="(hole, i) in sheet.holes" :key="i">
      <rect class="hole-rect" :x="hole.x" :y="hole.y" :width="hole.w" :height="hole.h" rx="1.5" />
      <text class="hole-label" :x="hole.x + 4" :y="hole.y + 11">
        裁空 {{ Math.round(hole.w) }}×{{ Math.round(hole.h) }}
      </text>
    </g>

    <!-- 已放牌子 -->
    <g
      v-for="p in sheetPieces"
      :key="p.id"
      :data-piece-id="p.id"
      @pointerdown="(e) => onPieceDown(e, p)"
      @dblclick="onDblClick(p)"
    >
      <rect
        :class="['piece', { selected: p.id === selectedId, affected: p.affected }]"
        :x="p.x"
        :y="p.y"
        :width="boxOf(p).w"
        :height="boxOf(p).h"
        :fill="colorOf(p)"
        rx="1.5"
      />
      <GrainMarks :piece="p" />
      <text class="piece-label" :x="p.x + boxOf(p).w / 2" :y="p.y + boxOf(p).h / 2 + 3">
        {{ nameOf(p) }} {{ p.rotation }}°
      </text>
      <g v-if="p.affected">
        <circle :cx="p.x + boxOf(p).w - 6" :cy="p.y + 6" r="5" fill="#a8701c" />
        <text
          :x="p.x + boxOf(p).w - 6"
          :y="p.y + 9"
          font-size="9"
          fill="#fff"
          text-anchor="middle"
          font-weight="700"
        >!</text>
      </g>
    </g>

    <!-- 选中牌子的四边空隙 -->
    <g v-if="selectedOnSheet && !drag.active">
      <text
        v-for="g in selectedGaps"
        :key="g.side"
        :class="['gap-label', { bad: g.gap !== null && g.gap < kerf }]"
        :x="gapLabelPos(g.side, selectedRect).x"
        :y="gapLabelPos(g.side, selectedRect).y"
      >{{ g.gap === null ? '—' : round1(g.gap) + 'mm' }}</text>
    </g>

    <!-- 切割预览 -->
    <g v-if="cutForThis">
      <rect
        class="cut-rect"
        :x="cutForThis.rect.x"
        :y="cutForThis.rect.y"
        :width="cutForThis.rect.w"
        :height="cutForThis.rect.h"
        @pointerdown="onCutDown"
        style="cursor: move"
      />
      <rect
        v-for="id in cutForThis.crossedPieceIds"
        :key="'x' + id"
        class="cut-cross"
        v-bind="rectOfId(id)"
      />
      <rect
        v-for="id in cutForThis.containedPieceIds"
        :key="'c' + id"
        class="cut-contain"
        v-bind="rectOfId(id)"
      />
      <text
        :x="cutForThis.rect.x + 4"
        :y="cutForThis.rect.y + 12"
        font-size="10"
        fill="#2f6f9f"
        style="pointer-events: none; font-weight: 600"
      >余料 {{ Math.round(cutForThis.rect.w) }}×{{ Math.round(cutForThis.rect.h) }}mm</text>
    </g>

    <!-- 拖动幽灵（真实移动且悬停在该板时才渲染） -->
    <g v-if="drag.active && drag.moved && drag.hoverSheetId === sheet.id">
      <rect
        :class="['piece', ghostInvalid ? 'drag-invalid' : '']"
        v-bind="ghostRect"
        :fill="ghostColor"
        :opacity="0.75"
        rx="1.5"
      />
      <text
        class="piece-label"
        :x="ghostRect.x + ghostRect.w / 2"
        :y="ghostRect.y + ghostRect.h / 2 + 3"
      >{{ ghostName }} {{ drag.rotation }}°</text>
      <g v-for="(side, i) in ghostBadSides" :key="i">
        <line class="edge-flag" v-bind="edgeLine(side, ghostRect)" />
      </g>
      <text
        v-for="g in ghostGaps"
        :key="g.side"
        :class="['gap-label', { bad: g.gap !== null && g.gap < kerf }]"
        :x="gapLabelPos(g.side, ghostRect).x"
        :y="gapLabelPos(g.side, ghostRect).y"
      >{{ g.gap === null ? '—' : round1(g.gap) + 'mm' }}</text>
    </g>
  </svg>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import type { Piece, PlaqueType, Rect, Sheet, Side } from '../types';
import {
  measureGaps,
  pieceBoxSize,
  pieceRect,
  round1,
  validatePiece,
} from '../geometry';
import {
  beginPieceDrag,
  drag,
  dragOffset,
  setDragHover,
  snap,
  updateDrag,
} from '../useDrag';
import GrainMarks from './GrainMarks.vue';
import {
  cut as cutState,
  getType,
  kerf,
  pieces,
  rotatePiece,
  selectedId,
  selectedPiece,
  select,
  types,
  updateCut,
} from '../store';

const props = defineProps<{ sheet: Sheet; scale: number }>();

const PAD_X = 20;
const PAD_Y = 24;
const SNAP_PROXIMITY = 2; // mm

const svgEl = ref<SVGSVGElement | null>(null);

const sheetPieces = computed(() => pieces.filter((p) => p.sheetId === props.sheet.id));
const selectedOnSheet = computed(() =>
  selectedPiece.value && selectedPiece.value.sheetId === props.sheet.id
    ? selectedPiece.value
    : null,
);
const selectedRect = computed(() =>
  selectedOnSheet.value
    ? pieceRect(selectedOnSheet.value, getType(selectedOnSheet.value.typeId)!)
    : ({ x: 0, y: 0, w: 0, h: 0 }),
);

function boxOf(p: Piece): { w: number; h: number } {
  return pieceBoxSize(getType(p.typeId)!, p.rotation);
}
function colorOf(p: Piece): string {
  return getType(p.typeId)!.color;
}
function nameOf(p: Piece): string {
  return getType(p.typeId)!.name;
}
function rectOfId(id: string): Rect {
  const p = pieces.find((x) => x.id === id)!;
  return pieceRect(p, getType(p.typeId)!);
}

const selectedGaps = computed(() => {
  const p = selectedOnSheet.value;
  if (!p) return [];
  return measureGaps(props.sheet, p, pieceRect(p, getType(p.typeId)!), pieces, types, kerf.value);
});

const cutForThis = computed(() =>
  cutState.value && cutState.value.sheetId === props.sheet.id ? cutState.value : null,
);

// ---------- 坐标换算（viewBox 偏移 PAD） ----------
function toBoard(e: PointerEvent): { x: number; y: number } {
  const el = svgEl.value!;
  const r = el.getBoundingClientRect();
  return {
    x: (e.clientX - r.left) / props.scale - PAD_X,
    y: (e.clientY - r.top) / props.scale - PAD_Y,
  };
}

// ---------- 牌子拖动 ----------
function onPieceDown(e: PointerEvent, p: Piece): void {
  if (cutForThis.value || e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  select(p.id);
  const r = pieceRect(p, getType(p.typeId)!);
  const b = toBoard(e);
  beginPieceDrag(p.id, p.typeId, p.sheetId, p.rotation, b.x - r.x, b.y - r.y, e);
}

function onPointerMove(e: PointerEvent): void {
  if (cutMove.value.active) {
    moveCut(e);
    return;
  }
  if (!drag.active) return;
  updateDrag(e);
  const b = toBoard(e);
  const off = dragOffset();
  const t = getType(drag.typeId)!;
  let x = b.x - off.x;
  let y = b.y - off.y;
  const size = pieceBoxSize(t, drag.rotation);

  const snapEnabled = !e.shiftKey;
  x = snap(x, 1, snapEnabled);
  y = snap(y, 1, snapEnabled);
  if (snapEnabled) ({ x, y } = proximitySnap({ x, y, w: size.w, h: size.h }));

  const reason = validateGhost({ x, y, w: size.w, h: size.h }, t);
  setDragHover(props.sheet.id, x, y, reason);
}

function onPointerLeave(): void {
  if (!cutMove.value.active && drag.active) setDragHover(null, 0, 0, drag.invalidReason);
}

function onWindowUp(): void {
  cutMove.value.active = false;
}

function validateGhost(rect: Rect, t: PlaqueType): string | null {
  if (t.grained && !t.allowedRotations.includes(drag.rotation)) {
    return '纹向限制：该牌子只能横向放置（0°/180°）';
  }
  const issues = validatePiece(
    props.sheet,
    rect,
    pieces,
    types,
    drag.kind === 'piece' ? drag.pieceId : undefined,
  );
  return issues.length ? issues.map((i) => i.message).join('；') : null;
}

const ghostRect = computed<Rect>(() => {
  const t = getType(drag.typeId);
  if (!t) return { x: 0, y: 0, w: 0, h: 0 };
  const size = pieceBoxSize(t, drag.rotation);
  return { x: drag.boardX, y: drag.boardY, w: size.w, h: size.h };
});
const ghostInvalid = computed(() => drag.invalidReason !== null);
const ghostColor = computed(() => getType(drag.typeId)?.color ?? '#999');
const ghostName = computed(() => getType(drag.typeId)?.name ?? '');

const ghostBadSides = computed<Side[]>(() => {
  if (!drag.invalidReason) return [];
  const issues = validatePiece(
    props.sheet,
    ghostRect.value,
    pieces,
    types,
    drag.kind === 'piece' ? drag.pieceId : undefined,
  );
  return [...new Set(issues.flatMap((i) => i.sides))];
});

const ghostGaps = computed(() => {
  const t = getType(drag.typeId);
  if (!t) return [];
  const probe: Piece = {
    id: drag.kind === 'piece' ? drag.pieceId : '__probe__',
    typeId: t.id,
    sheetId: props.sheet.id,
    x: ghostRect.value.x,
    y: ghostRect.value.y,
    rotation: drag.rotation,
  };
  return measureGaps(props.sheet, probe, ghostRect.value, pieces, types, kerf.value);
});

function edgeLine(side: Side, r: Rect) {
  switch (side) {
    case 'left':
      return { x1: r.x, y1: r.y, x2: r.x, y2: r.y + r.h };
    case 'right':
      return { x1: r.x + r.w, y1: r.y, x2: r.x + r.w, y2: r.y + r.h };
    case 'top':
      return { x1: r.x, y1: r.y, x2: r.x + r.w, y2: r.y };
    case 'bottom':
      return { x1: r.x, y1: r.y + r.h, x2: r.x + r.w, y2: r.y + r.h };
  }
}

function gapLabelPos(side: Side, r: Rect): { x: number; y: number } {
  switch (side) {
    case 'left':
      return { x: r.x - 7, y: r.y + r.h / 2 };
    case 'right':
      return { x: r.x + r.w + 7, y: r.y + r.h / 2 };
    case 'top':
      return { x: r.x + r.w / 2, y: r.y - 4 };
    case 'bottom':
      return { x: r.x + r.w / 2, y: r.y + r.h + 11 };
  }
}

// ---------- 临边吸附 ----------
function proximitySnap(r: Rect): Rect {
  let { x, y } = r;
  const vLines = new Set<number>([0, props.sheet.w]);
  const hLines = new Set<number>([0, props.sheet.h]);
  for (const hole of props.sheet.holes) {
    vLines.add(hole.x);
    vLines.add(hole.x + hole.w);
    hLines.add(hole.y);
    hLines.add(hole.y + hole.h);
  }
  for (const p of sheetPieces.value) {
    if (drag.kind === 'piece' && p.id === drag.pieceId) continue;
    const pr = pieceRect(p, getType(p.typeId)!);
    vLines.add(pr.x);
    vLines.add(pr.x + pr.w);
    hLines.add(pr.y);
    hLines.add(pr.y + pr.h);
  }
  for (const line of vLines) {
    if (Math.abs(x - line) <= SNAP_PROXIMITY) x = line;
    if (Math.abs(x + r.w - line) <= SNAP_PROXIMITY) x = line - r.w;
  }
  for (const line of hLines) {
    if (Math.abs(y - line) <= SNAP_PROXIMITY) y = line;
    if (Math.abs(y + r.h - line) <= SNAP_PROXIMITY) y = line - r.h;
  }
  return { ...r, x, y };
}

// ---------- 切割矩形拖动 ----------
const cutMove = ref({ active: false, offX: 0, offY: 0 });

function onCutDown(e: PointerEvent): void {
  if (!cutForThis.value) return;
  e.preventDefault();
  (e.target as Element).setPointerCapture(e.pointerId);
  const b = toBoard(e);
  cutMove.value = {
    active: true,
    offX: b.x - cutForThis.value.rect.x,
    offY: b.y - cutForThis.value.rect.y,
  };
}

function moveCut(e: PointerEvent): void {
  if (!cutForThis.value) return;
  const b = toBoard(e);
  const r = cutForThis.value.rect;
  updateCut(props.sheet.id, { ...r, x: b.x - cutMove.value.offX, y: b.y - cutMove.value.offY });
}

function onDblClick(p: Piece): void {
  rotatePiece(p.id, 90);
}

onMounted(() => window.addEventListener('pointerup', onWindowUp));
onUnmounted(() => window.removeEventListener('pointerup', onWindowUp));
</script>

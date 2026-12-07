<template>
  <div class="app">
    <header class="toolbar">
      <h1>木刻小牌 · 纸板排版</h1>
      <div class="group">
        <button :disabled="!canUndo" @click="undo">↶ 撤销</button>
        <button :disabled="!canRedo" @click="redo">↷ 重做</button>
      </div>
      <div class="group">
        <label>裁条宽度</label>
        <input type="number" min="0" step="0.5" :value="kerf" @change="onKerfInput" />
        <label>mm</label>
      </div>
      <div class="group">
        <label>缩放</label>
        <button class="tiny" @click="zoom(-0.1)">−</button>
        <span style="min-width: 44px; text-align: center">{{ Math.round(scale * 100) }}%</span>
        <button class="tiny" @click="zoom(0.1)">＋</button>
        <button class="tiny" @click="fitScale">适应</button>
      </div>
      <div class="group">
        <button class="primary" @click="doPrint">打印位置图</button>
        <button @click="resetAll">重置练习板</button>
      </div>
    </header>

    <div class="main">
      <TypePanel />

      <main ref="canvasArea" class="canvas-area">
        <div class="board-wrap">
          <BoardBlock
            v-for="s in orderedSheets"
            :key="s.id"
            :sheet="s"
            :scale="scale"
            @start-cut="startCut"
          />
          <div style="color: var(--muted); font-size: 12px; padding: 4px 4px 12px">
            把牌子拖到板外空白处松手即放回料堆。所有矩形按真实毫米尺寸绘制（缩放仅影响屏幕显示）。
          </div>
        </div>
      </main>

      <Inspector />
    </div>

    <!-- 拖动跟随提示：放手前即显示不合格原因（纯点击不显示） -->
    <div
      v-if="drag.active && drag.moved"
      :class="['drag-hint', drag.invalidReason ? 'invalid' : '']"
      :style="{ left: drag.hintX + 'px', top: drag.hintY + 'px' }"
    >
      <template v-if="drag.invalidReason">✗ {{ drag.invalidReason }}</template>
      <template v-else>松开即放置（Shift 自由放置，R 旋转，Esc 取消）</template>
    </div>

    <div v-if="toast" :class="['toast', toast.kind === 'error' ? 'error' : '']">
      {{ toast.text }}
    </div>
  </div>

  <PrintSheets />
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import TypePanel from './components/TypePanel.vue';
import BoardBlock from './components/BoardBlock.vue';
import Inspector from './components/Inspector.vue';
import PrintSheets from './components/PrintSheets.vue';
import {
  canRedo,
  canUndo,
  commitDrop,
  getSheet,
  getType,
  kerf,
  nudgePiece,
  pieces,
  redo,
  resetAll,
  rotatePiece,
  selectedPiece,
  sheets,
  showToast,
  startCut,
  toast,
  types,
  undo,
  updateKerf,
} from './store';
import { abortNewDrag, cancelDrag, commitHoveredDrop, drag, setDragHover, updateDrag } from './useDrag';
import { pieceBoxSize, validatePiece } from './geometry';

const scale = ref(0.9);
const canvasArea = ref<HTMLElement | null>(null);

// 子板排在父板后面，保证“从哪张板分出来”看得出来
const orderedSheets = computed(() =>
  [...sheets].sort((a, b) => depth(a.id) - depth(b.id) || sheets.indexOf(a) - sheets.indexOf(b)),
);
function depth(id: string): number {
  let d = 0;
  let cur = sheets.find((s) => s.id === id);
  const seen = new Set<string>();
  while (cur?.parentId && !seen.has(cur.id)) {
    seen.add(cur.id);
    d++;
    cur = sheets.find((s) => s.id === cur!.parentId);
  }
  return d;
}

function fitScale(): void {
  const el = canvasArea.value;
  if (!el || sheets.length === 0) return;
  const maxW = Math.max(...sheets.map((s) => s.w + 40));
  const avail = el.clientWidth - 70;
  scale.value = Math.min(1.2, Math.max(0.25, avail / maxW));
}

function zoom(delta: number): void {
  scale.value = Math.min(2, Math.max(0.2, Math.round((scale.value + delta) * 100) / 100));
}

function onKerfInput(e: Event): void {
  updateKerf(Number((e.target as HTMLInputElement).value) || 0);
}

function doPrint(): void {
  window.print();
}

// 全局 pointerup 收口：
// - 未超过移动阈值 → 视为点击（选中即可，不移动、不入历史）
// - 在板上松手 → 按 hover 提交；板外空白 → 料堆；面板外 → 取消
function onWindowUp(e: PointerEvent): void {
  if (!drag.active) return;
  if (!drag.moved) {
    if (drag.kind === 'new') abortNewDrag(); // 料堆上的纯点击：回收占位牌
    else {
      drag.active = false;
      drag.hoverSheetId = null;
      drag.invalidReason = null;
    }
    return;
  }
  const target = e.target as Element;
  const onSheet = target.closest('svg.sheet-svg');
  if (onSheet && drag.hoverSheetId) {
    commitHoveredDrop();
    return;
  }
  if (target.closest('.canvas-area')) {
    // 拖到画布空白：已有牌放回料堆；新拖放直接回收占位牌
    if (drag.kind === 'piece') {
      commitDrop(drag.pieceId, null, 0, 0, drag.rotation, false);
      drag.active = false;
      drag.hoverSheetId = null;
      drag.invalidReason = null;
      showToast('已放回料堆');
    } else {
      abortNewDrag();
    }
  } else {
    cancelDrag();
  }
}

// 键盘：R 拖动中旋转、方向键微调、Esc 取消、Ctrl+Z/Y
function onKey(e: KeyboardEvent): void {
  const tag = (e.target as HTMLElement)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

  if ((e.key === 'r' || e.key === 'R') && drag.active) {
    e.preventDefault();
    rotateDuringDrag(e.shiftKey ? -90 : 90);
    return;
  }
  if (e.key === 'Escape' && drag.active) {
    cancelDrag();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    redo();
    return;
  }
  const p = selectedPiece.value;
  if (!p || p.sheetId === null) return;
  const step = e.shiftKey ? 10 : 1;
  const map: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  if (map[e.key]) {
    e.preventDefault();
    nudgePiece(p.id, map[e.key][0], map[e.key][1], step);
  }
}

function rotateDuringDrag(delta: 90 | -90): void {
  const t = getType(drag.typeId);
  if (!t) return;
  const next = (((drag.rotation + delta) % 360) + 360) % 360 as 0 | 90 | 180 | 270;
  if (t.grained && !t.allowedRotations.includes(next)) {
    showToast('纹向限制：不能转到该方向', 'error');
    return;
  }
  drag.rotation = next;
  // 立即重算校验（不等下一次 mousemove）
  if (drag.hoverSheetId) {
    const sheet = getSheet(drag.hoverSheetId);
    if (sheet) {
      const size = pieceBoxSize(t, next);
      const rect = { x: drag.boardX, y: drag.boardY, w: size.w, h: size.h };
      const issues = validatePiece(
        sheet,
        rect,
        pieces,
        types,
        drag.kind === 'piece' ? drag.pieceId : undefined,
      );
      const grainBad = t.grained && !t.allowedRotations.includes(next);
      setDragHover(
        sheet.id,
        drag.boardX,
        drag.boardY,
        grainBad ? '纹向限制：该牌子只能横向放置' : issues.length ? issues.map((i) => i.message).join('；') : null,
      );
    }
  }
}

function onWindowMove(e: PointerEvent): void {
  if (drag.active) updateDrag(e);
}

onMounted(() => {
  window.addEventListener('keydown', onKey);
  window.addEventListener('pointermove', onWindowMove);
  window.addEventListener('pointerup', onWindowUp);
  fitScale();
});
onUnmounted(() => {
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('pointermove', onWindowMove);
  window.removeEventListener('pointerup', onWindowUp);
});

void rotatePiece;
</script>

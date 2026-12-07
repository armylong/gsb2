<template>
  <aside class="panel right inspector">
    <h2>检查器</h2>

    <!-- 切割模式 -->
    <div v-if="cut" class="cut-panel">
      <b>余料切割模式</b>
      <p style="margin: 6px 0; color: var(--muted)">
        拖动蓝色框选位置，也可直接输入坐标。确认后切出的余料会成为新板。
      </p>
      <div class="cut-field"><label>X</label><input type="number" v-model.number="cutDraft.x" @input="applyCut" /></div>
      <div class="cut-field"><label>Y</label><input type="number" v-model.number="cutDraft.y" @input="applyCut" /></div>
      <div class="cut-field"><label>宽</label><input type="number" v-model.number="cutDraft.w" @input="applyCut" /></div>
      <div class="cut-field"><label>高</label><input type="number" v-model.number="cutDraft.h" @input="applyCut" /></div>
      <div style="margin: 6px 0; color: var(--error)" v-if="cut.crossedPieceIds.length">
        刀路经过 {{ cut.crossedPieceIds.length }} 块牌子（红色），确认会被拒绝
      </div>
      <div style="margin: 6px 0; color: var(--ok)" v-else>
        刀路未经过牌子
      </div>
      <div style="margin: 6px 0; color: var(--muted)">
        余料内将随板搬走 {{ cut.containedPieceIds.length }} 块牌子（绿框）
      </div>
      <div class="btn-row">
        <button class="primary" @click="doConfirmCut">确认切出余料板</button>
        <button @click="exitCut">取消</button>
      </div>
    </div>

    <template v-else-if="sp && st">
      <h2 style="margin-top: 0">{{ st.name }}</h2>
      <div class="kv"><span class="k">所在纸板</span><span>{{ sheetName }}</span></div>
      <div class="kv"><span class="k">位置 (x, y)</span><span>{{ round1(sp.x) }}, {{ round1(sp.y) }} mm</span></div>
      <div class="kv"><span class="k">当前尺寸</span><span>{{ box.w }}×{{ box.h }} mm</span></div>
      <div class="kv"><span class="k">方向</span><span>{{ sp.rotation }}°{{ st.grained ? '（纹向牌）' : '' }}</span></div>
      <div class="kv" v-if="sp.affected"><span class="k">状态</span><span style="color: var(--warn)">受影响</span></div>

      <h2>操作</h2>
      <div class="btn-row">
        <button :disabled="!canRotate(-90)" @click="rotate(-90)">↺ 90°</button>
        <button :disabled="!canRotate(90)" @click="rotate(90)">↻ 90°</button>
        <button @click="backToTray">放回料堆</button>
      </div>
      <p class="empty">双击牌子也可顺时针转 90°；方向键微调 1mm，Shift+方向键 10mm。</p>

      <h2>四边空隙（裁条宽度 {{ kerf }}mm）</h2>
      <div v-for="g in gaps" :key="g.side" :class="['gap-row', g.gap !== null && g.gap < kerf ? 'bad' : '']">
        <span>{{ sideName(g.side) }} → {{ g.against }}</span>
        <span>{{ g.gap === null ? '—' : round1(g.gap) + ' mm' }}</span>
      </div>

      <div v-if="sp.affected" style="margin-top: 10px">
        <h2>受影响原因</h2>
        <p style="font-size: 12px; color: var(--warn); line-height: 1.6">{{ sp.affectedReason }}</p>
        <button class="tiny" @click="markFixed">标记为已修正</button>
      </div>
    </template>

    <p v-else class="empty">
      点选一块牌子查看位置、方向和四边空隙。<br /><br />
      操作提示：<br />
      · 从左侧料堆拖牌子到纸板；拖动中实时显示四边空隙，不合格的边段标红并提示原因<br />
      · 拖动默认 1mm 吸附、临边 2mm 内自动对齐；按住 Shift 自由放置<br />
      · 跨板拖动时数量自动跟着变；放置失败原位置保留<br />
      · 在板标题栏点「切余料」可切出矩形余料继续排版
    </p>
  </aside>
</template>

<script setup lang="ts">
import { computed, reactive, watch } from 'vue';
import type { Rect, Side } from '../types';
import { measureGaps, pieceBoxSize, pieceRect, round1 } from '../geometry';
import {
  clearAffectedFlag,
  commitDrop,
  confirmCut,
  cut,
  exitCut,
  getSheet,
  getType,
  kerf,
  pieces,
  rotatePiece,
  selectedPiece,
  select,
  showToast,
  types,
  updateCut,
} from '../store';

const sp = selectedPiece;
const st = computed(() => (sp.value ? getType(sp.value.typeId) : undefined));
const box = computed(() => (sp.value && st.value ? pieceBoxSize(st.value, sp.value.rotation) : { w: 0, h: 0 }));
const sheetName = computed(() => (sp.value ? getSheet(sp.value.sheetId)?.name ?? '料堆' : ''));

const gaps = computed(() => {
  if (!sp.value || sp.value.sheetId === null || !st.value) return [];
  const sheet = getSheet(sp.value.sheetId)!;
  return measureGaps(sheet, sp.value, pieceRect(sp.value, st.value), pieces, types, kerf.value);
});

function sideName(s: Side): string {
  return { left: '左', top: '上', right: '右', bottom: '下' }[s];
}

function canRotate(delta: number): boolean {
  if (!sp.value || !st.value) return false;
  const next = (((sp.value.rotation + delta) % 360) + 360) % 360;
  return !st.value.grained || st.value.allowedRotations.includes(next as 0 | 90 | 180 | 270);
}
function rotate(delta: 90 | -90): void {
  if (sp.value) rotatePiece(sp.value.id, delta);
}
function backToTray(): void {
  if (!sp.value) return;
  commitDrop(sp.value.id, null, 0, 0, sp.value.rotation, false);
  select(null);
}
function markFixed(): void {
  if (sp.value) clearAffectedFlag(sp.value.id);
}

// 切割草稿输入
const cutDraft = reactive<Rect>({ x: 0, y: 0, w: 0, h: 0 });
watch(
  cut,
  (c) => {
    if (c) Object.assign(cutDraft, c.rect);
  },
  { immediate: true },
);
function applyCut(): void {
  if (cut.value) updateCut(cut.value.sheetId, { ...cutDraft });
}
function doConfirmCut(): void {
  const r = confirmCut();
  if (!r.ok && r.reason) {
    showToast(r.reason, 'error');
  }
}
</script>

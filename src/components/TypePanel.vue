<template>
  <aside class="panel">
    <h2>料堆（拖到纸板上）</h2>
    <div v-for="t in types" :key="t.id" class="tray-item">
      <div>
        <span class="swatch" :style="{ background: t.color }" />
        <span class="name">{{ t.name }}</span>
        <span :class="['grain-tag', t.grained ? '' : 'no']" style="margin-left: 6px">
          {{ t.grained ? '有纹向 · 仅 0/180°' : '无纹向 · 任意方向' }}
        </span>
      </div>
      <div class="meta">
        {{ t.w }}×{{ t.h }}mm ｜ 计划 {{ t.count }} 块 ｜ 已放 {{ placedCount(t.id) }} ｜ 料堆 {{ trayCount(t.id) }}
      </div>
      <span
        :class="['tray-chip', trayCount(t.id) === 0 ? 'disabled' : '']"
        @pointerdown="(e) => trayCount(t.id) > 0 && beginNewDrag(t.id, e)"
      >
        拖一块到纸板
      </span>
    </div>

    <h2>牌子类型</h2>
    <TypeEditor />
    <button class="tiny" style="width: 100%" @click="addType">＋ 新增牌子类型</button>

    <h2>受影响的牌（{{ affectedPieces.length }}）</h2>
    <p v-if="affectedPieces.length === 0" class="empty" style="color: var(--muted); font-size: 12px">
      暂无。修改尺寸或裁条宽度后，不合格的牌会列在这里逐块修正。
    </p>
    <div v-for="p in affectedPieces" :key="p.id" class="affected-list-item">
      <div>
        <b>{{ getType(p.typeId)?.name }}</b>
        <span style="color: var(--muted)">（{{ getSheet(p.sheetId)?.name ?? '料堆' }}）</span>
      </div>
      <div class="reason">{{ p.affectedReason }}</div>
      <button class="tiny" @click="jumpTo(p.id)">选中这块</button>
    </div>
  </aside>
</template>

<script setup lang="ts">
import TypeEditor from './TypeEditor.vue';
import { beginNewDrag } from '../useDrag';
import {
  addType,
  affectedPieces,
  getSheet,
  getType,
  placedCount,
  select,
  trayCount,
  types,
} from '../store';

async function jumpTo(id: string): Promise<void> {
  select(id);
  const el = document.querySelector(`[data-piece-id="${id}"]`);
  el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
</script>

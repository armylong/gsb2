<script setup lang="ts">
import { computed, ref } from 'vue';
import { useAppStore } from '../store';
import QuadratMap from './QuadratMap.vue';
import ParticipationPanel from './ParticipationPanel.vue';
import CellDetail from './CellDetail.vue';
import { FILL, STROKE, VISUAL_LABEL } from '../lib/visual';
import type { Batch, BoxRect } from '../types';

const props = defineProps<{
  batch: Batch;
  side: 'A' | 'B';
}>();

const store = useAppStore();
const tool = ref<'pan' | 'box-include' | 'box-exclude'>('pan');

const filter = computed(() => store.filters[props.batch.id]);
const selectedCellId = computed(() => store.selectedCellId.value);
const followOk = computed(() => {
  if (!selectedCellId.value) return null;
  return props.batch.cells.some((c) => c.cellId === selectedCellId.value);
});

function onBoxCommit(box: BoxRect): void {
  const mode = tool.value === 'box-include' ? 'include' : 'exclude';
  store.setBox(props.batch.id, box);
  store.setBoxMode(props.batch.id, mode);
  tool.value = 'pan';
  store.showToast('框选已按数据坐标保存,缩放不会改变实际范围');
}

function clearBox(): void {
  store.setBox(props.batch.id, null);
  store.setBoxMode(props.batch.id, 'none');
}

const legendItems: Array<keyof typeof VISUAL_LABEL> = ['ok', 'zero', 'unmeasured', 'unusable', 'remeasure', 'excluded-manual', 'excluded-box'];
</script>

<template>
  <section class="panel batch-card">
    <header class="card-head">
      <div class="title-line">
        <span class="side-badge" :class="side">{{ side }}</span>
        <select
          :value="batch.id"
          @change="side === 'A' ? (store.batchAId.value = ($event.target as HTMLSelectElement).value) : (store.batchBId.value = ($event.target as HTMLSelectElement).value)"
        >
          <option v-for="b in store.dataset.batches" :key="b.id" :value="b.id">{{ b.label }}</option>
        </select>
      </div>
      <div class="meta muted small">
        {{ batch.visitDate }} · {{ batch.layoutName }}
      </div>
      <p v-if="selectedCellId" class="follow small" :class="{ lost: !followOk }">
        <template v-if="followOk">
          跟随小格 <strong>{{ selectedCellId }}</strong>(按编号,不按位置)
        </template>
        <template v-else>
          小格 <strong>{{ selectedCellId }}</strong> 不在本批次布置内(已移除或尚未划入),不做就近配对
        </template>
      </p>
    </header>

    <div class="toolbar">
      <button :class="{ active: tool === 'pan' }" @click="tool = 'pan'">平移/点选</button>
      <button :class="{ active: tool === 'box-include' }" @click="tool = 'box-include'">框一块试算</button>
      <button :class="{ active: tool === 'box-exclude' }" @click="tool = 'box-exclude'">框一块剔除</button>
      <button v-if="filter.box" class="ghost" @click="clearBox">清除框选</button>
      <button class="ghost" @click="store.resetFilter(batch.id)">重置本批条件</button>
    </div>

    <QuadratMap :batch="batch" :tool="tool" @cell-click="store.selectCell" @box-commit="onBoxCommit" />

    <div v-if="filter.box" class="box-info small muted">
      框选({{ filter.boxMode === 'include' ? '只算框内' : '剔除框内' }}):
      x {{ filter.box.x.toFixed(2) }}–{{ (filter.box.x + filter.box.w).toFixed(2) }} m,
      y {{ filter.box.y.toFixed(2) }}–{{ (filter.box.y + filter.box.h).toFixed(2) }} m
    </div>

    <div class="legend">
      <span v-for="k in legendItems" :key="k" class="legend-item">
        <i class="swatch" :style="{ background: FILL[k], borderColor: STROKE[k] }"></i>
        {{ VISUAL_LABEL[k] }}
      </span>
    </div>

    <p class="note small muted">{{ batch.note }}</p>

    <ParticipationPanel :batch="batch" />

    <CellDetail :batch="batch" />
  </section>
</template>

<style scoped>
.batch-card {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.card-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.title-line {
  display: flex;
  align-items: center;
  gap: 8px;
}
.title-line select {
  font-weight: 650;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  padding: 5px 8px;
  background: var(--panel);
}
.side-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  color: #fff;
  font-weight: 700;
  font-size: 12px;
}
.side-badge.A {
  background: var(--accent);
}
.side-badge.B {
  background: var(--purple);
}
.follow {
  margin: 2px 0 0;
  padding: 4px 8px;
  border-radius: 7px;
  background: var(--accent-soft);
  color: var(--accent-ink);
}
.follow.lost {
  background: var(--gray-soft);
  color: var(--muted);
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.toolbar button {
  font-size: 12.5px;
  padding: 4px 10px;
}
.box-info {
  background: var(--panel-2);
  border: 1px dashed var(--line-strong);
  border-radius: 7px;
  padding: 5px 8px;
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--ink-2);
}
.swatch {
  width: 13px;
  height: 13px;
  border-radius: 3px;
  border: 1px solid;
  display: inline-block;
}
.note {
  margin: 0;
}
</style>

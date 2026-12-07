<script setup lang="ts">
// 通用 4x4 投影格：支持三种图层（对比状态 / 目标布尔 / 实际布尔），
// 行/列标题与四周朝向徽标由 ViewSpec 提供；点击只抛出 ViewCellRef，行为由父级决定。
import { computed } from 'vue'
import { N, type DiffStatus, type Grid, type ViewCellRef } from '../domain/types'
import { STATUS_META, type ViewSpec } from '../domain/views'

const props = defineProps<{
  spec: ViewSpec
  layer: 'compare' | 'target' | 'actual'
  status?: DiffStatus[][]
  grid?: Grid
  filledTone?: 'target' | 'actual'
  conflictKeys?: readonly string[]
  probeKey?: string | null
}>()

const emit = defineEmits<{
  (e: 'cell-click', ref: ViewCellRef): void
}>()

const conflictSet = computed(() => new Set(props.conflictKeys ?? []))
const cols = Array.from({ length: N }, (_, i) => i)
const rows = Array.from({ length: N }, (_, i) => i)

function keyOf(r: number, c: number): string {
  return `${props.spec.key}:${r}:${c}`
}

function cellClasses(r: number, c: number): Record<string, boolean> {
  const key = keyOf(r, c)
  return {
    'pg-cell': true,
    'is-clickable': true,
    'is-conflict': conflictSet.value.has(key),
    'is-probe': props.probeKey === key,
    [`diff-${props.status?.[r]?.[c] ?? 'empty'}`]: props.layer === 'compare',
    'is-filled-target': props.layer !== 'compare' && !!props.grid?.[r]?.[c] && props.filledTone !== 'actual',
    'is-filled-actual': props.layer !== 'compare' && !!props.grid?.[r]?.[c] && props.filledTone === 'actual',
  }
}

function ariaLabel(r: number, c: number): string {
  const base = `${props.spec.name}，${props.spec.rowLabels[r]}，${props.spec.colLabels[c]}`
  if (props.layer === 'compare' && props.status) {
    return `${base}，${STATUS_META[props.status[r][c]].label}`
  }
  if (props.layer !== 'compare' && props.grid) {
    return `${base}，${props.grid[r][c] ? '有影子' : '无影子'}`
  }
  return base
}

function onClick(r: number, c: number): void {
  emit('cell-click', { view: props.spec.key, r, c })
}
</script>

<template>
  <div class="projection-grid" :data-view="spec.key">
    <div class="pg-head">
      <span class="pg-corner" aria-hidden="true">层＼列</span>
      <span v-for="c in cols" :key="`h${c}`" class="pg-colhead" :title="spec.colAxis">{{ spec.colLabels[c] }}</span>
    </div>
    <div class="pg-body">
      <template v-for="r in rows" :key="`r${r}`">
        <span class="pg-rowhead" :title="spec.rowAxis">{{ spec.rowLabels[r] }}</span>
        <button
          v-for="c in cols"
          :key="`cell-${r}-${c}`"
          type="button"
          class="pg-cell"
          :class="cellClasses(r, c)"
          :aria-label="ariaLabel(r, c)"
          :title="ariaLabel(r, c)"
          @click="onClick(r, c)"
        >
          <span v-if="layer === 'compare'" class="pg-inner">
            <span v-if="status?.[r]?.[c] === 'match'" class="pg-glyph glyph-match">✓</span>
            <span v-else-if="status?.[r]?.[c] === 'extra'" class="pg-glyph glyph-extra">＋</span>
            <span v-else-if="status?.[r]?.[c] === 'missing'" class="pg-glyph glyph-missing">？</span>
          </span>
          <span v-else-if="grid?.[r]?.[c]" class="pg-block" aria-hidden="true"></span>
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.projection-grid {
  width: 100%;
  user-select: none;
}
.pg-head,
.pg-body {
  display: grid;
  grid-template-columns: 58px repeat(4, minmax(0, 1fr));
  gap: 4px;
}
.pg-head {
  margin-bottom: 5px;
}
.pg-corner {
  font-size: 10px;
  color: #94a3b8;
  display: flex;
  align-items: center;
  justify-content: center;
}
.pg-colhead,
.pg-rowhead {
  font-size: 10.5px;
  line-height: 1.2;
  color: #64748b;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  white-space: nowrap;
}
.pg-rowhead {
  justify-content: flex-end;
  padding-right: 2px;
  writing-mode: horizontal-tb;
}
.pg-cell {
  position: relative;
  aspect-ratio: 1 / 1;
  border-radius: 10px;
  border: 1.5px solid #e2e8f0;
  background: #f8fafc;
  padding: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: transform 0.12s ease, box-shadow 0.12s ease, background 0.15s ease, border-color 0.15s ease;
  cursor: default;
  min-width: 0;
}
.pg-cell.is-clickable {
  cursor: pointer;
}
.pg-cell.is-clickable:hover {
  transform: translateY(-1px) scale(1.04);
  box-shadow: 0 4px 10px rgba(15, 23, 42, 0.14);
  z-index: 2;
}
.pg-cell:focus-visible {
  outline: 3px solid rgba(79, 70, 229, 0.55);
  outline-offset: 1px;
}

/* 对比图层配色 */
.pg-cell.diff-match {
  background: linear-gradient(145deg, #4ade80, #22c55e);
  border-color: #16a34a;
}
.pg-cell.diff-extra {
  background: linear-gradient(145deg, #fbbf24, #f59e0b);
  border-color: #d97706;
}
.pg-cell.diff-missing {
  background: repeating-linear-gradient(45deg, #dbeafe 0 6px, #bfdbfe 6px 12px);
  border: 2px dashed #3b82f6;
}
.pg-cell.diff-empty {
  background: #f1f5f9;
  border-color: #e2e8f0;
}
.pg-glyph {
  font-size: clamp(13px, 2.4vw, 20px);
  font-weight: 800;
  line-height: 1;
}
.glyph-match {
  color: #ffffff;
  text-shadow: 0 1px 2px rgba(20, 83, 45, 0.45);
}
.glyph-extra {
  color: #7c2d12;
}
.glyph-missing {
  color: #1d4ed8;
  font-size: clamp(12px, 2vw, 17px);
}

/* 目标 / 实际图层 */
.pg-cell.is-filled-target {
  background: linear-gradient(145deg, #818cf8, #4f46e5);
  border-color: #4338ca;
  box-shadow: inset 0 -3px 0 rgba(30, 27, 75, 0.25);
}
.pg-cell.is-filled-actual {
  background: linear-gradient(145deg, #2dd4bf, #0f766e);
  border-color: #115e59;
  box-shadow: inset 0 -3px 0 rgba(19, 78, 74, 0.3);
}
.pg-block {
  width: 52%;
  height: 52%;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.85);
  box-shadow: inset 0 -2px 0 rgba(0, 0, 0, 0.12);
}

/* 定位探针环 */
.pg-cell.is-probe {
  box-shadow: 0 0 0 3px #0f172a, 0 0 0 6px rgba(255, 255, 255, 0.9);
  transform: scale(1.06);
  z-index: 3;
}
/* 冲突证据红圈 */
.pg-cell.is-conflict {
  animation: conflict-pulse 1.1s ease-in-out infinite;
  z-index: 2;
}
@keyframes conflict-pulse {
  0%,
  100% {
    box-shadow: 0 0 0 2px rgba(220, 38, 38, 0.9), 0 0 0 0 rgba(220, 38, 38, 0.45);
  }
  50% {
    box-shadow: 0 0 0 3px rgba(220, 38, 38, 1), 0 0 0 7px rgba(220, 38, 38, 0);
  }
}
</style>

<script setup lang="ts">
import { computed } from 'vue'
import { PIECES, SIZE_META } from '../pattern/catalog'
import { store, setPointCoord, restoreSize, restorePoint, selectPoint } from '../store'

const size = computed(() => store.dataset[store.activeSize])
const sizeColor = computed(() => SIZE_META[store.activeSize].color)

function onCoord(pointId: string, axis: 'x' | 'y', e: Event): void {
  const v = parseFloat((e.target as HTMLInputElement).value)
  if (!Number.isNaN(v)) setPointCoord(store.activeSize, pointId, axis, v)
}

function isChanged(pointId: string): boolean {
  const cur = size.value.points[pointId]
  const base = size.value.basePoints[pointId]
  return Math.hypot(cur.x - base.x, cur.y - base.y) > 0.005
}

const changedCount = computed(
  () => Object.keys(size.value.points).filter((id) => isChanged(id)).length,
)
</script>

<template>
  <div>
    <div class="point-hint">
      当前修正对象：<strong :style="{ color: sizeColor }">{{ SIZE_META[store.activeSize].name }}（{{ size.code }}）</strong>。
      可直接在画布上拖拽圆点，或在这里输入坐标（cm）；也可选中点后用方向键微调（Shift＝1cm）。
      每次修改都进入撤销栈，且只影响这个号型，另外两号数据独立。
    </div>

    <div class="btn-row" style="margin-top: 0; margin-bottom: 14px">
      <button class="btn btn-ghost btn-sm" :disabled="changedCount === 0" @click="restoreSize(store.activeSize)">
        还原本号全部（{{ changedCount }} 个点已改）
      </button>
      <button class="btn btn-ghost btn-sm" @click="store.rightTab = 'diff'">查看前后对照 →</button>
    </div>

    <div v-for="piece in PIECES" :key="piece.id" class="point-group">
      <div class="point-group-head">
        <span class="piece-chip" :style="{ background: sizeColor }">{{ piece.short }}</span>
        {{ piece.label }}的定位点
        <span style="margin-left: auto; font-weight: 600; color: var(--ink-faint); font-size: 11px">
          {{ piece.points.filter((p) => isChanged(p.id)).length }} 个已改
        </span>
      </div>
      <div
        v-for="pd in piece.points"
        :key="pd.id"
        class="point-row"
        :class="{ selected: store.selectedPoint?.size === store.activeSize && store.selectedPoint?.pointId === pd.id }"
      >
        <span class="point-name" :title="pd.id" @click="selectPoint(store.activeSize, pd.id)">
          {{ pd.label }}
          <span v-if="isChanged(pd.id)" style="color: var(--warn); font-weight: 800">●</span>
        </span>
        <input
          type="number"
          step="0.1"
          :aria-label="pd.label + ' X 坐标'"
          :value="size.points[pd.id].x"
          @change="onCoord(pd.id, 'x', $event)"
          @focus="selectPoint(store.activeSize, pd.id)"
        />
        <input
          type="number"
          step="0.1"
          :aria-label="pd.label + ' Y 坐标'"
          :value="size.points[pd.id].y"
          @change="onCoord(pd.id, 'y', $event)"
          @focus="selectPoint(store.activeSize, pd.id)"
        />
        <button
          class="restore-one"
          title="还原这个点"
          :disabled="!isChanged(pd.id)"
          @click="restorePoint(store.activeSize, pd.id)"
        >
          ↺
        </button>
      </div>
    </div>
  </div>
</template>

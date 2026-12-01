<script setup lang="ts">
import { computed } from 'vue'
import { SIZE_META } from '../pattern/catalog'
import { computeSizeDiff } from '../pattern/check'
import { store, restoreSize, restorePoint, undo, redo } from '../store'

const size = computed(() => store.dataset[store.activeSize])
const diff = computed(() => computeSizeDiff(size.value))

const fmtDelta = (v: number, digits = 2): string => (v >= 0 ? '+' : '') + v.toFixed(digits)
</script>

<template>
  <div>
    <div class="point-hint">
      这里把<strong>当前号型的现状</strong>与<strong>练习载入时的原始数据</strong>逐项对照：拖动过的定位点、因此改变长度的缝边、以及跟着曲边移动而改变端距的缺口都会列出。
      撤销栈与顶栏撤销按钮等价；每条改动也可单独还原。
    </div>

    <div class="diff-summary">
      <div class="diff-stat">
        <div class="n" :style="{ color: diff.pointChanges.length ? 'var(--warn)' : 'var(--ok)' }">{{ diff.pointChanges.length }}</div>
        <div class="t">改动定位点</div>
      </div>
      <div class="diff-stat">
        <div class="n" :style="{ color: diff.edgeChanges.length ? 'var(--warn)' : 'var(--ok)' }">{{ diff.edgeChanges.length }}</div>
        <div class="t">受影响缝边</div>
      </div>
      <div class="diff-stat">
        <div class="n" :style="{ color: diff.changedNotchIds.size ? 'var(--err)' : 'var(--ok)' }">{{ diff.changedNotchIds.size }}</div>
        <div class="t">端距变化缺口</div>
      </div>
    </div>

    <div class="btn-row" style="margin-top: 0">
      <button class="btn btn-ghost btn-sm" :disabled="store.historyPast.length === 0" @click="undo">↶ 撤销上一步</button>
      <button class="btn btn-ghost btn-sm" :disabled="store.historyFuture.length === 0" @click="redo">↷ 重做</button>
      <button class="btn btn-danger-ghost btn-sm" :disabled="!diff.hasChanges" @click="restoreSize(store.activeSize)">
        还原本号全部
      </button>
    </div>

    <label class="tool-toggle" style="margin: 10px 0 6px; padding: 0">
      <input type="checkbox" v-model="store.showDiffHighlight" />
      在画布上高亮改动边（琥珀色流动虚线）与原始点位置（空心方框）
    </label>

    <div v-if="!diff.hasChanges" class="empty-state">
      <span class="empty-icon">✂️</span>
      <div>
        {{ SIZE_META[store.activeSize].name }} 目前与练习原始数据一致。<br />
        切到「定位点」页或直接在画布上拖动一个圆点，<br />
        这里会立刻显示是哪条边、哪个缺口发生了变化。
      </div>
    </div>

    <template v-else>
      <div class="section-title" style="margin-top: 12px">定位点变化</div>
      <div v-for="pc in diff.pointChanges" :key="pc.pointId" class="diff-item">
        <div class="diff-item-head">
          <span>{{ pc.pieceLabel }} · {{ pc.label }}</span>
          <span class="delta-chip">移动 {{ pc.moved.toFixed(2) }} cm</span>
          <button class="restore-one" title="还原该点" @click="restorePoint(store.activeSize, pc.pointId)">↺</button>
        </div>
        <div class="diff-detail">
          坐标 <span class="mono">({{ pc.from.x.toFixed(1) }}, {{ pc.from.y.toFixed(1) }})</span>
          → <span class="mono">({{ pc.to.x.toFixed(1) }}, {{ pc.to.y.toFixed(1) }})</span>
          ｜ Δx {{ fmtDelta(pc.dx) }}，Δy {{ fmtDelta(pc.dy) }}
        </div>
      </div>

      <div class="section-title" style="margin-top: 16px">缝边与缺口变化</div>
      <div v-for="ec in diff.edgeChanges" :key="ec.edgeId" class="diff-item">
        <div class="diff-item-head">
          <span>{{ ec.pieceLabel }} · {{ ec.label }}</span>
          <span class="delta-chip" :style="{ background: Math.abs(ec.delta) > store.thresholds.lengthTol ? 'var(--err-bg)' : 'var(--warn-bg)', color: Math.abs(ec.delta) > store.thresholds.lengthTol ? 'var(--err)' : 'var(--warn)' }">
            边长 {{ ec.fromLen.toFixed(2) }} → {{ ec.toLen.toFixed(2) }}（{{ fmtDelta(ec.delta) }}）
          </span>
        </div>
        <div v-if="ec.notches.length" class="diff-detail">
          <div v-for="nc in ec.notches" :key="nc.notchId" class="diff-notch-line">
            缺口「{{ nc.label }}」端距 {{ nc.fromDist.toFixed(2) }} → {{ nc.toDist.toFixed(2) }} cm（{{ fmtDelta(nc.delta) }}）
          </div>
        </div>
        <div v-else class="diff-detail">该边上的缺口按弧长比例跟随，端距变化小于 0.005cm。</div>
      </div>
    </template>
  </div>
</template>

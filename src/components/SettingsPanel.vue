<script setup lang="ts">
import type { Settings } from '../composables/useProofState'
import type { BlankPlacement, FlipAxis, ReadDirection } from '../lib/imposition'
import SplitEditor from './SplitEditor.vue'

defineProps<{
  settings: Settings
  canUndo: boolean
  autoSizes: number[]
  effectiveSizes: number[]
}>()

const emit = defineEmits<{
  (e: 'update', patch: Partial<Settings>): void
  (e: 'undo'): void
  (e: 'reset'): void
  (e: 'affected', vols: Set<number>): void
}>()

function onApply(patch: Partial<Settings>) {
  emit('update', patch)
}
</script>

<template>
  <aside class="sidebar no-print">
    <div class="brand">
      <h1>中缝订拼版校样</h1>
      <p>骑马钉折手:编号 + 朝向箭头,核对每张纸正反面与读者翻页顺序。</p>
    </div>

    <div class="field">
      <label>真实内页数量</label>
      <input
        type="number"
        min="1"
        max="200"
        :value="settings.pageCount"
        @change="emit('update', { pageCount: Math.max(1, Number(($event.target as HTMLInputElement).value) || 1), volumeSizes: [] })"
      />
      <div class="preset-row">
        <button class="btn" @click="emit('update', { pageCount: 8, volumeSizes: [] })">预置 8 页</button>
        <button class="btn" @click="emit('update', { pageCount: 10, volumeSizes: [] })">预置 10 页(需补白)</button>
      </div>
    </div>

    <div class="field">
      <label>阅读/翻纸方向</label>
      <div class="seg">
        <button
          :class="{ on: settings.direction === 'ltr' }"
          @click="emit('update', { direction: 'ltr' as ReadDirection })"
        >
          左翻(书脊在左)
        </button>
        <button
          :class="{ on: settings.direction === 'rtl' }"
          @click="emit('update', { direction: 'rtl' as ReadDirection })"
        >
          右翻(书脊在右)
        </button>
      </div>
    </div>

    <div class="field">
      <label>看背面的翻转轴</label>
      <div class="seg">
        <button
          :class="{ on: settings.flipAxis === 'vertical' }"
          @click="emit('update', { flipAxis: 'vertical' as FlipAxis })"
        >
          竖翻·翻长边
        </button>
        <button
          :class="{ on: settings.flipAxis === 'horizontal' }"
          @click="emit('update', { flipAxis: 'horizontal' as FlipAxis })"
        >
          横翻·翻短边
        </button>
      </div>
    </div>

    <div class="field">
      <label>补白位置(非 4 倍数时)</label>
      <div class="seg">
        <button
          :class="{ on: settings.blankPlacement === 'tail' }"
          @click="emit('update', { blankPlacement: 'tail' as BlankPlacement })"
        >
          空白接尾部
        </button>
        <button
          :class="{ on: settings.blankPlacement === 'beforeBackCover' }"
          @click="emit('update', { blankPlacement: 'beforeBackCover' as BlankPlacement })"
        >
          空白放封底前
        </button>
      </div>
      <p class="hint">真实内页编号不变;中间分册的空白只能放在该册尾部。</p>
    </div>

    <div class="field">
      <label>单册最多张数(每张 4 页)</label>
      <input
        type="number"
        min="1"
        max="20"
        :value="settings.maxSheetsPerVolume"
        @change="emit('update', { maxSheetsPerVolume: Math.max(1, Number(($event.target as HTMLInputElement).value) || 1) })"
      />
    </div>

    <SplitEditor
      :settings="settings"
      :auto-sizes="autoSizes"
      :effective-sizes="effectiveSizes"
      @apply="onApply"
      @affected="(v: Set<number>) => emit('affected', v)"
      @undo="emit('undo')"
    />

    <div class="field" style="margin-top: auto">
      <div style="display: flex; gap: 8px">
        <button class="btn primary" style="flex: 1" :disabled="!canUndo" @click="emit('undo')">
          撤回上一步
        </button>
        <button class="btn ghost" @click="emit('reset')">重置</button>
      </div>
      <p class="hint">页数、方向、补白、拆分的每次修改都可逐步撤回。</p>
    </div>
  </aside>
</template>

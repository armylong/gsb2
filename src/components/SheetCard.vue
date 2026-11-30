<script setup lang="ts">
import type { FlipAxis, Sheet } from '../lib/imposition'
import FlipBanner from './FlipBanner.vue'
import PagePanel from './PagePanel.vue'

defineProps<{
  sheet: Sheet
  flipAxis: FlipAxis
  selectedPage: number | null
  affected?: boolean
}>()

const emit = defineEmits<{
  (e: 'pick', page: number): void
  (e: 'print-sheet'): void
}>()
</script>

<template>
  <section class="sheet-card" :class="{ affected }">
    <header class="sheet-head">
      <div>
        <span class="title">第 {{ sheet.indexInVolume + 1 }} 张纸</span>
        <span class="sub">
          外→内顺序 {{ sheet.indexInVolume + 1 }};正面在前,翻纸后为反面
        </span>
      </div>
      <button class="btn" @click="emit('print-sheet')">打印此张</button>
    </header>

    <div class="side-block">
      <div class="side-label">
        <span>正面(朝上一面)</span>
        <span>外口 — 中缝 — 外口</span>
      </div>
      <div class="sheet-grid">
        <PagePanel
          :panel="sheet.front.left"
          :picked="sheet.front.left.ref.page === selectedPage"
          @click="!sheet.front.left.ref.blank && emit('pick', sheet.front.left.ref.page!)"
        />
        <div class="fold-line"><span>中缝折线</span></div>
        <PagePanel
          :panel="sheet.front.right"
          :picked="sheet.front.right.ref.page === selectedPage"
          @click="!sheet.front.right.ref.blank && emit('pick', sheet.front.right.ref.page!)"
        />
      </div>
    </div>

    <FlipBanner :axis="flipAxis" />

    <div class="side-block">
      <div class="side-label">
        <span>反面(按上方方式翻纸后所见)</span>
        <span>外口 — 中缝 — 外口</span>
      </div>
      <div class="sheet-grid">
        <PagePanel
          :panel="sheet.back.left"
          :picked="sheet.back.left.ref.page === selectedPage"
          @click="!sheet.back.left.ref.blank && emit('pick', sheet.back.left.ref.page!)"
        />
        <div class="fold-line"><span>中缝折线</span></div>
        <PagePanel
          :panel="sheet.back.right"
          :picked="sheet.back.right.ref.page === selectedPage"
          @click="!sheet.back.right.ref.blank && emit('pick', sheet.back.right.ref.page!)"
        />
      </div>
    </div>
  </section>
</template>

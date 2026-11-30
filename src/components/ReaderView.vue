<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { buildReaderSpreads, type Volume } from '../lib/imposition'
import PagePanel from './PagePanel.vue'

const props = defineProps<{
  volume: Volume
  direction: 'ltr' | 'rtl'
  selectedPage: number | null
}>()

const emit = defineEmits<{ (e: 'pick', page: number): void }>()

const spreads = computed(() => buildReaderSpreads(props.volume, props.direction))
const cursor = ref(0)

watch(
  () => props.volume.index,
  () => (cursor.value = 0),
)

const current = computed(() => spreads.value[cursor.value])
const realPages = computed(() => props.volume.sequence.filter((r) => !r.blank))

function go(delta: number) {
  cursor.value = Math.min(Math.max(0, cursor.value + delta), spreads.value.length - 1)
}

function jumpToPage(page: number) {
  const idx = spreads.value.findIndex(
    (s) => s.left?.page === page || s.right?.page === page,
  )
  if (idx >= 0) cursor.value = idx
}
</script>

<template>
  <div class="reader-wrap">
    <div class="hint">
      {{ direction === 'ltr' ? '左翻阅读:封面在右,自右向左翻页' : '右翻阅读:封面在左,自左向右翻页' }}
      · 共 {{ spreads.length }} 个展口
    </div>

    <div class="reader-stage">
      <button class="btn" :disabled="cursor === 0" @click="go(-1)">← 上一展口</button>
      <div class="reader-spread">
        <template v-if="current?.left">
          <PagePanel
            :panel="{
              ref: current.left,
              position: 'left',
              gutterEdge: 'right',
              orientationDeg: 0,
            }"
            :picked="current.left.page === selectedPage"
            @click="!current.left!.blank && emit('pick', current.left!.page!)"
          />
        </template>
        <div v-else class="reader-empty" />
        <template v-if="current?.right">
          <PagePanel
            :panel="{
              ref: current.right,
              position: 'right',
              gutterEdge: 'left',
              orientationDeg: 0,
            }"
            :picked="current.right.page === selectedPage"
            @click="!current.right!.blank && emit('pick', current.right!.page!)"
          />
        </template>
        <div v-else class="reader-empty" />
      </div>
      <button class="btn" :disabled="cursor === spreads.length - 1" @click="go(1)">
        下一展口 →
      </button>
    </div>

    <div class="reader-nav">
      <span class="pos">
        展口 {{ cursor + 1 }} / {{ spreads.length }}
        <template v-if="current?.kind === 'cover'">(封面)</template>
        <template v-else-if="current?.kind === 'back-cover'">(封底)</template>
      </span>
    </div>

    <div class="page-jump">
      <button
        v-for="ref in volume.sequence"
        :key="ref.slot"
        :class="{ blankpage: ref.blank, on: ref.page === selectedPage }"
        :title="ref.blank ? ref.label : `跳到第 ${ref.page} 页所在展口`"
        @click="!ref.blank && (jumpToPage(ref.page!), emit('pick', ref.page!))"
      >
        {{ ref.blank ? '白' : ref.page }}
      </button>
    </div>
    <p class="hint">真实内页 {{ realPages.length }} 页,空白 {{ volume.blanks.length }} 页;点编号可跳到对应展口。</p>
  </div>
</template>

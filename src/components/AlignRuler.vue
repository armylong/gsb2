<script setup lang="ts">
import { computed } from 'vue'
import type { ControlKey, ExprFieldKey, StageConfig, StageMetrics } from '../types'
import { deriveConfig } from '../composables/useStage'
import { equivalentRows, formatPx, type EquivalentRow, type ResolveContext, type ResolveKind } from '../lib/expr'
import { CONTROL_META } from '../lib/layout'

const props = defineProps<{
  config: StageConfig
  metrics: StageMetrics | null
}>()

const emit = defineEmits<{
  (e: 'fill', field: ExprFieldKey, exprText: string): void
  (e: 'focus-control', key: ControlKey): void
}>()

interface RulerGroup {
  key: string
  title: string
  kind: ResolveKind
  field: ExprFieldKey
  target: number
  rows: EquivalentRow[]
  maxPx: number
  owners: ControlKey[]
  dataKind: string
}

const ctx = computed<ResolveContext>(() => {
  if (props.metrics) {
    return {
      root: props.metrics.rootFontPx,
      cardFont: props.metrics.cardFontPx,
      innerFont: props.metrics.innerFontPx,
      cardContentWidth: props.metrics.cardContentWidth,
    }
  }
  const d = deriveConfig(props.config)
  return {
    root: d.rootFontPx,
    cardFont: d.cardFontPx,
    innerFont: d.innerFontPx,
    cardContentWidth: d.cardContentWidth,
  }
})

const groups = computed<RulerGroup[]>(() => {
  const c = ctx.value
  const make = (
    key: string,
    title: string,
    kind: ResolveKind,
    field: ExprFieldKey,
    target: number,
    dataKind: string,
  ): RulerGroup => {
    const rows = equivalentRows(target, kind, c)
    const owners = [...new Set(rows.flatMap((r) => r.owners))]
    const maxPx = Math.max(target, ...rows.map((r) => r.px), 24)
    return { key, title, kind, field, target, rows, maxPx: Math.ceil(maxPx) + 18, owners, dataKind }
  }
  if (props.metrics) {
    return [
      make('innerFont', '内层字号 · 同值写法对齐尺', 'innerFont', 'innerFont', props.metrics.innerFontPx, 'innerFont'),
      make('padLeft', '左留白 · 同值写法对齐尺', 'pad', 'padLeft', props.metrics.padLeftPx, 'padLeft'),
      make('padRight', '右留白 · 同值写法对齐尺', 'pad', 'padRight', props.metrics.padRightPx, 'padRight'),
    ]
  }
  const d = deriveConfig(props.config)
  return [
    make('innerFont', '内层字号 · 同值写法对齐尺', 'innerFont', 'innerFont', d.innerFontPx, 'innerFont'),
    make('padLeft', '左留白 · 同值写法对齐尺', 'pad', 'padLeft', d.padLeftPx, 'padLeft'),
    make('padRight', '右留白 · 同值写法对齐尺', 'pad', 'padRight', d.padRightPx, 'padRight'),
  ]
})
</script>

<template>
  <section class="panel-section ruler-section" data-testid="align-ruler">
    <h2 class="section-title">
      <span class="step-no">3</span>
      同值写法对齐尺
      <span class="section-note">不同写法换算到同一零基线，末端对齐即数值相同</span>
    </h2>

    <p class="ruler-footnote" style="margin: 0 0 12px">
      每一组都以当前实测像素为目标，列出 px / rem / em / % / 一层加减式的等价写法；
      横条宽度就是该写法在<b>当前语境</b>下的像素结果。点「填入」可把写法放进对应输入框，
      再去改外层控件，观察哪些横条会伸长或缩短。
    </p>

    <div v-for="g in groups" :key="g.key" class="ruler-group" :data-kind="g.dataKind" :data-testid="`ruler-${g.key}`">
      <div class="ruler-head">
        <span class="ruler-title">{{ g.title }}</span>
        <span class="ruler-target">目标 {{ formatPx(g.target) }}px</span>
        <span style="flex: 1" />
        <button
          v-for="owner in g.owners"
          :key="owner"
          class="owner-chip"
          type="button"
          :data-testid="`ruler-owner-${g.key}-${owner}`"
          @click="emit('focus-control', owner)"
        >
          受 {{ CONTROL_META[owner].short }} 影响 ↗
        </button>
      </div>

      <div class="ruler-track-scroll">
        <div class="ruler-track">
          <div v-for="(row, i) in g.rows" :key="`${g.key}-${i}-${row.exprText}`" class="ruler-row">
            <span class="ruler-expr" :title="row.hint" :data-testid="`ruler-expr-${g.key}-${i}`">{{ row.exprText }}</span>
            <div class="ruler-bar-area" :style="{ width: `${g.maxPx}px` }">
              <div
                class="ruler-bar"
                :style="{ width: `${Math.max(row.px, 1)}px` }"
                :title="`${row.exprText} = ${formatPx(row.px)}px（${row.hint}）`"
                :data-testid="`ruler-bar-${g.key}-${i}`"
              />
              <div class="ruler-bar-end" :style="{ left: `${row.px}px` }" />
            </div>
            <span class="ruler-px">{{ formatPx(row.px) }}px</span>
            <button
              class="ruler-fill"
              type="button"
              :data-testid="`ruler-fill-${g.key}-${i}`"
              @click="emit('fill', g.field, row.exprText)"
            >
              填入
            </button>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

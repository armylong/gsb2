<script setup lang="ts">
import { computed } from 'vue'
import type { ControlKey, ImpactMark, LayerId, StageConfig, StageMetrics } from '../types'
import {
  parseExpr,
  breakdown,
  evaluate,
  formatPx,
  type Expr,
  type ResolveContext,
  type ResolveKind,
  type TermBreakdown,
} from '../lib/expr'
import { deriveConfig } from '../composables/useStage'
import { buildVerifyRows, allRowsVerified } from '../lib/verify'
import { FRAME } from '../lib/layout'

const props = defineProps<{
  config: StageConfig
  metrics: StageMetrics | null
  selected: LayerId
  impact: Partial<Record<string, ImpactMark>>
}>()

const emit = defineEmits<{
  (e: 'update:selected', layer: LayerId): void
  (e: 'focus-control', key: ControlKey): void
}>()

const LAYERS: { id: LayerId; label: string }[] = [
  { id: 'page', label: '页面 .page' },
  { id: 'card', label: '卡片 .card' },
  { id: 'inner', label: '内层 .inner' },
]

/** 解释用的基准语境：优先浏览器实测值，首帧未量到时用纯模型 */
const ctx = computed<ResolveContext>(() => {
  const c = props.config
  if (props.metrics) {
    return {
      root: props.metrics.rootFontPx,
      cardFont: props.metrics.cardFontPx,
      innerFont: props.metrics.innerFontPx,
      cardContentWidth: props.metrics.cardContentWidth,
    }
  }
  const d = deriveConfig(c)
  return {
    root: d.rootFontPx,
    cardFont: d.cardFontPx,
    innerFont: d.innerFontPx,
    cardContentWidth: d.cardContentWidth,
  }
})

function safeExpr(text: string): Expr | null {
  try {
    return parseExpr(text)
  } catch {
    return null
  }
}

const cardExpr = computed(() => safeExpr(props.config.cardFont))
const innerExpr = computed(() => safeExpr(props.config.innerFont))
const padLeftExpr = computed(() => safeExpr(props.config.padLeft))
const padRightExpr = computed(() => safeExpr(props.config.padRight))

function rowsFor(expr: Expr | null, kind: ResolveKind): TermBreakdown[] {
  if (!expr) return []
  return breakdown(expr, kind, ctx.value)
}

const cardRows = computed(() => rowsFor(cardExpr.value, 'cardFont'))
const innerRows = computed(() => rowsFor(innerExpr.value, 'innerFont'))
const padLeftRows = computed(() => rowsFor(padLeftExpr.value, 'pad'))
const padRightRows = computed(() => rowsFor(padRightExpr.value, 'pad'))

const cardResult = computed(() =>
  cardExpr.value ? evaluate(cardExpr.value, 'cardFont', ctx.value) : NaN,
)
const innerResult = computed(() =>
  innerExpr.value ? evaluate(innerExpr.value, 'innerFont', ctx.value) : NaN,
)
const padLeftResult = computed(() =>
  padLeftExpr.value ? evaluate(padLeftExpr.value, 'pad', ctx.value) : NaN,
)
const padRightResult = computed(() =>
  padRightExpr.value ? evaluate(padRightExpr.value, 'pad', ctx.value) : NaN,
)

const verifyRows = computed(() => (props.metrics ? buildVerifyRows(props.config, props.metrics) : []))
const allOk = computed(() => allRowsVerified(verifyRows.value))

function signedDelta(d: number): string {
  return `${d >= 0 ? '+' : ''}${formatPx(d)}`
}

function mark(key: string): ImpactMark | undefined {
  return props.impact[key]
}

function focus(owner: ControlKey | null) {
  if (owner) emit('focus-control', owner)
}

const widthDeductions = computed(() => [
  { label: '.page 左右边框', value: 2 * FRAME.pageBorderX },
  { label: '.page 左右内边距', value: 2 * FRAME.pagePadX },
  { label: '.card 左右边框', value: 2 * FRAME.cardBorderX },
  { label: '.card 左右内边距', value: 2 * FRAME.cardPadX },
])

const widthRemainder = computed(
  () => props.config.pageWidth - widthDeductions.value.reduce((s, d) => s + d.value, 0),
)
</script>

<template>
  <section class="panel-section explain-section" data-testid="explain-panel">
    <h2 class="section-title">
      <span class="step-no">1</span>
      选中层的计算解释
      <span class="section-note">点基准胶囊 / 链上节点可回到对应控件</span>
      <div class="layer-tabs" role="tablist" aria-label="选择解释层级">
        <button
          v-for="l in LAYERS"
          :key="l.id"
          class="layer-tab"
          :class="{ active: selected === l.id }"
          role="tab"
          :aria-selected="selected === l.id"
          :data-testid="`layer-tab-${l.id}`"
          @click="emit('update:selected', l.id)"
        >
          {{ l.label }}
        </button>
      </div>
    </h2>

    <!-- ============ 内层（默认）：字号链 + 字号/左右留白逐项展开 ============ -->
    <template v-if="selected === 'inner'">
      <div class="chain" data-testid="font-chain">
        <button class="chain-node" type="button" data-testid="chain-root" @click="emit('focus-control', 'root')">
          <span class="cn-label">根字号 &lt;html&gt;</span>
          <span class="cn-value">{{ formatPx(ctx.root) }}px</span>
          <span class="cn-expr">rem 的基准</span>
        </button>
        <span class="chain-arrow">→</span>
        <button class="chain-node" type="button" data-testid="chain-card" @click="emit('focus-control', 'cardFont')">
          <span class="cn-label">卡片 .card 字号</span>
          <span class="cn-value">{{ formatPx(ctx.cardFont) }}px</span>
          <span class="cn-expr">{{ config.cardFont }}</span>
          <span v-if="mark('cardFontPx')" class="impact-badge" style="margin-top: 4px">
            受影响 {{ signedDelta(mark('cardFontPx')!.delta) }}px
          </span>
        </button>
        <span class="chain-arrow">→</span>
        <button class="chain-node" type="button" data-testid="chain-inner" @click="emit('focus-control', 'innerFont')">
          <span class="cn-label">内层 .inner 字号</span>
          <span class="cn-value">{{ formatPx(ctx.innerFont) }}px</span>
          <span class="cn-expr">{{ config.innerFont }}</span>
          <span v-if="mark('innerFontPx')" class="impact-badge" style="margin-top: 4px">
            受影响 {{ signedDelta(mark('innerFontPx')!.delta) }}px
          </span>
        </button>
      </div>

      <!-- 内层字号 -->
      <div class="explain-block" data-testid="explain-font">
        <div class="explain-head">
          <span class="prop-name">内层字号 font-size</span>
          <span class="prop-expr">{{ config.innerFont }}</span>
          <span v-if="mark('innerFontPx')" class="impact-badge" data-testid="impact-innerFont">
            受影响 {{ signedDelta(mark('innerFontPx')!.delta) }}px
          </span>
          <span class="prop-result">= {{ formatPx(innerResult) }}px</span>
        </div>
        <div v-for="(r, i) in innerRows" :key="`if-${i}`" class="term-row">
          <span class="term-math">{{ r.math }}</span>
          <span class="term-arrow">=</span>
          <span class="term-px">{{ formatPx(r.px) }}px</span>
          <button class="base-link" type="button" @click="focus(r.owner)">
            {{ r.baseLabel }} <b>{{ r.basePx != null ? formatPx(r.basePx) : '' }}px</b>
            <span class="jump">跳到控件 ↗</span>
          </button>
        </div>
        <div class="trap-note">
          <b>易算反：</b>
          <span>
            写在 <b>font-size</b> 上的 <code>em / %</code> 看的是<b>父级卡片</b>的计算字号；
            而写在 <b>padding</b> 上的 <code>em</code> 看的是<b>内层自己</b>算出来的字号（见下方留白）。
          </span>
        </div>
      </div>

      <!-- 左留白 -->
      <div class="explain-block" data-testid="explain-pad-left">
        <div class="explain-head">
          <span class="prop-name" style="color: var(--left)">左留白 padding-left</span>
          <span class="prop-expr">{{ config.padLeft }}</span>
          <span v-if="mark('padLeftPx')" class="impact-badge" data-testid="impact-padLeft">
            受影响 {{ signedDelta(mark('padLeftPx')!.delta) }}px
          </span>
          <span class="prop-result" style="color: var(--left)">= {{ formatPx(padLeftResult) }}px</span>
        </div>
        <div v-for="(r, i) in padLeftRows" :key="`pl-${i}`" class="term-row">
          <span class="term-math">{{ r.math }}</span>
          <span class="term-arrow">=</span>
          <span class="term-px">{{ formatPx(r.px) }}px</span>
          <button class="base-link" type="button" @click="focus(r.owner)">
            {{ r.baseLabel }} <b>{{ r.basePx != null ? formatPx(r.basePx) : '' }}px</b>
            <span class="jump">跳到控件 ↗</span>
          </button>
        </div>
      </div>

      <!-- 右留白 -->
      <div class="explain-block" data-testid="explain-pad-right">
        <div class="explain-head">
          <span class="prop-name" style="color: var(--right)">右留白 padding-right</span>
          <span class="prop-expr">{{ config.padRight }}</span>
          <span v-if="mark('padRightPx')" class="impact-badge" data-testid="impact-padRight">
            受影响 {{ signedDelta(mark('padRightPx')!.delta) }}px
          </span>
          <span class="prop-result" style="color: var(--right)">= {{ formatPx(padRightResult) }}px</span>
        </div>
        <div v-for="(r, i) in padRightRows" :key="`pr-${i}`" class="term-row">
          <span class="term-math">{{ r.math }}</span>
          <span class="term-arrow">=</span>
          <span class="term-px">{{ formatPx(r.px) }}px</span>
          <button class="base-link" type="button" @click="focus(r.owner)">
            {{ r.baseLabel }} <b>{{ r.basePx != null ? formatPx(r.basePx) : '' }}px</b>
            <span class="jump">跳到控件 ↗</span>
          </button>
        </div>
        <div class="trap-note">
          <b>易算反：</b>
          <span>
            留白上的 <code>em</code> 基准是 <b>.inner 自身字号 {{ formatPx(ctx.innerFont) }}px</b>
            （它可能已经是 em 套出来的）；留白上的 <code>%</code> 基准是
            <b>卡片内容盒宽 {{ formatPx(ctx.cardContentWidth) }}px</b>，与字号无关。
          </span>
        </div>
      </div>
    </template>

    <!-- ============ 卡片层 ============ -->
    <template v-else-if="selected === 'card'">
      <div class="explain-block">
        <div class="explain-head">
          <span class="prop-name">卡片字号 .card font-size</span>
          <span class="prop-expr">{{ config.cardFont }}</span>
          <span v-if="mark('cardFontPx')" class="impact-badge">
            受影响 {{ signedDelta(mark('cardFontPx')!.delta) }}px
          </span>
          <span class="prop-result">= {{ formatPx(cardResult) }}px</span>
        </div>
        <div v-for="(r, i) in cardRows" :key="`cf-${i}`" class="term-row">
          <span class="term-math">{{ r.math }}</span>
          <span class="term-arrow">=</span>
          <span class="term-px">{{ formatPx(r.px) }}px</span>
          <button class="base-link" type="button" @click="focus(r.owner)">
            {{ r.baseLabel }} <b>{{ r.basePx != null ? formatPx(r.basePx) : '' }}px</b>
            <span class="jump">跳到控件 ↗</span>
          </button>
        </div>
        <div class="trap-note">
          <b>层级关系：</b>
          <span>
            .card 的父级是 .page，而 .page 没有单独设字号、继承 &lt;html&gt; 根字号
            {{ formatPx(ctx.root) }}px，所以卡片写法里的 em / % 都以根字号为基准；
            卡片字号又是内层 <code>em / %</code> 字号的基准。
          </span>
        </div>
      </div>
      <div class="explain-block">
        <div class="explain-head">
          <span class="prop-name">卡片内容盒宽度（内层百分数留白的包含块）</span>
          <span class="prop-result">{{ formatPx(ctx.cardContentWidth) }}px</span>
        </div>
        <div class="term-row">
          <button class="base-link" type="button" @click="emit('focus-control', 'pageWidth')">
            父框宽度 {{ config.pageWidth }}px ↗
          </button>
          <span class="term-arrow">−</span>
          <span v-for="d in widthDeductions" :key="d.label" class="term-math">
            {{ d.label }} {{ d.value }}
          </span>
          <span class="term-arrow">=</span>
          <span class="term-px">{{ formatPx(widthRemainder) }}px</span>
        </div>
      </div>
    </template>

    <!-- ============ 页面层 ============ -->
    <template v-else>
      <div class="explain-block">
        <div class="explain-head">
          <span class="prop-name">页面 .page（父框）宽度</span>
          <span class="prop-expr">{{ config.pageWidth }}px</span>
          <span v-if="mark('cardContentWidth')" class="impact-badge">
            卡片内容宽受影响 {{ signedDelta(mark('cardContentWidth')!.delta) }}px
          </span>
          <span class="prop-result">→ 卡片内容宽 {{ formatPx(ctx.cardContentWidth) }}px</span>
        </div>
        <div class="term-row">
          <button class="base-link" type="button" @click="emit('focus-control', 'pageWidth')">
            去改父框宽度 ↗
          </button>
        </div>
        <div class="term-row">
          <span class="term-math">{{ config.pageWidth }}px</span>
          <span class="term-arrow">− 边框/内边距合计 96px</span>
          <span class="term-arrow">=</span>
          <span class="term-px">{{ formatPx(widthRemainder) }}px</span>
          <span class="section-note">（page 与 card 的左右边框 + 左右内边距，见布局常量）</span>
        </div>
        <div class="trap-note">
          <b>注意：</b>
          <span>
            改父框宽度只会影响<b>百分数留白</b>（% 的基准是卡片内容盒宽）和框体几何；
            不会改变任何 px / rem / em 写出的像素值（em 只随字号链变化）。
          </span>
        </div>
      </div>
      <div class="explain-block">
        <div class="explain-head">
          <span class="prop-name">根字号 &lt;html&gt;</span>
          <span class="prop-expr">{{ config.rootFontSize }}px</span>
          <span class="prop-result">rem 基准 {{ formatPx(ctx.root) }}px</span>
        </div>
        <div class="term-row">
          <button class="base-link" type="button" @click="emit('focus-control', 'root')">
            去改根字号 ↗
          </button>
          <span class="section-note">
            每个舞台是独立 iframe 文档，所以两个并排舞台可以各改各的根字号，rem 互不干扰。
          </span>
        </div>
      </div>
    </template>

    <!-- 浏览器实测核对表（需求 6 的验证凭据） -->
    <div class="explain-block" data-testid="verify-block">
      <div class="explain-head">
        <span class="prop-name">说明数 vs 浏览器实测量</span>
        <span
          class="verify-pill"
          :class="!metrics ? 'pending' : allOk ? 'ok' : 'warn'"
          data-testid="verify-status"
        >
          <span class="pulse-dot" />
          {{ !metrics ? '等待量取' : allOk ? '全部一致 ✓' : '存在偏差，请看红色行' }}
        </span>
      </div>
      <table v-if="verifyRows.length" class="verify-table" data-testid="verify-table">
        <thead>
          <tr>
            <th>项目</th>
            <th>说明计算</th>
            <th>computed</th>
            <th>几何量</th>
            <th>核对</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in verifyRows" :key="row.key" :data-testid="`verify-row-${row.key}`">
            <td style="font-family: var(--sans); font-weight: 700; color: var(--text-2)">{{ row.label }}</td>
            <td>{{ row.model != null ? formatPx(row.model) : '—' }}</td>
            <td>{{ row.browser != null ? formatPx(row.browser) : '—' }}</td>
            <td>{{ row.geometry != null ? formatPx(row.geometry) : '—' }}</td>
            <td>
              <span class="status-tag" :class="row.ok ? 'ok' : 'bad'">
                {{ row.ok ? '✓ 一致' : '✗ 偏差' }}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="section-note" style="margin: 0">
        iframe 加载后会用 getComputedStyle 与 getBoundingClientRect 回传真实测量值。
      </p>
    </div>
  </section>
</template>

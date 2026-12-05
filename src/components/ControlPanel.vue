<script setup lang="ts">
import { computed } from 'vue'
import type { ControlKey, ExprFieldKey, ImpactMark, StageConfig, StageMetrics } from '../types'
import type { Preset } from '../lib/presets'
import { ALL_PRESETS } from '../lib/presets'
import { deriveConfig } from '../composables/useStage'
import { formatPx, type ResolveContext } from '../lib/expr'
import ExprInput from './ExprInput.vue'

const props = defineProps<{
  stageId: string
  config: StageConfig
  metrics: StageMetrics | null
  impact: Partial<Record<string, ImpactMark>>
}>()

const emit = defineEmits<{
  (e: 'begin-batch', label: string, keys: ControlKey[]): void
  (e: 'number-live', key: 'rootFontSize' | 'pageWidth', value: number): void
  (e: 'end-batch'): void
  (e: 'commit-expr', key: ExprFieldKey, value: string): void
  (e: 'load-preset', preset: Preset): void
}>()

const RANGE_LIMITS: Record<'rootFontSize' | 'pageWidth', { min: number; max: number; step: number }> = {
  rootFontSize: { min: 12, max: 28, step: 1 },
  pageWidth: { min: 320, max: 880, step: 4 },
}

/** 输入框即时预览用的语境：优先实测基准 */
const context = computed<ResolveContext | null>(() => {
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

const measured = computed(() => {
  if (props.metrics) {
    return {
      root: props.metrics.rootFontPx,
      cardFont: props.metrics.cardFontPx,
      innerFont: props.metrics.innerFontPx,
      padLeft: props.metrics.padLeftPx,
      padRight: props.metrics.padRightPx,
      width: props.metrics.cardContentWidth,
    }
  }
  const d = deriveConfig(props.config)
  return {
    root: d.rootFontPx,
    cardFont: d.cardFontPx,
    innerFont: d.innerFontPx,
    padLeft: d.padLeftPx,
    padRight: d.padRightPx,
    width: d.cardContentWidth,
  }
})

function onRangeInput(key: 'rootFontSize' | 'pageWidth', e: Event) {
  const v = Number((e.target as HTMLInputElement).value)
  if (Number.isFinite(v)) emit('number-live', key, v)
}

function onNumberInput(key: 'rootFontSize' | 'pageWidth', e: Event) {
  const input = e.target as HTMLInputElement
  const v = Number(input.value)
  if (!Number.isFinite(v)) return
  const lim = RANGE_LIMITS[key]
  if (v < lim.min || v > lim.max) return // 越界输入先不生效，blur 时复位
  emit('number-live', key, v)
}

function resetNumberOnBlur(key: 'rootFontSize' | 'pageWidth', e: FocusEvent) {
  const input = e.target as HTMLInputElement
  const v = Number(input.value)
  const lim = RANGE_LIMITS[key]
  if (!Number.isFinite(v) || v < lim.min || v > lim.max) {
    input.value = String(props.config[key])
  } else {
    input.value = String(props.config[key])
  }
  emit('end-batch')
}

function startBatch(label: string, keys: ControlKey[]) {
  emit('begin-batch', label, keys)
}

function impactDelta(key: string): string | null {
  const mk = props.impact[key]
  if (!mk) return null
  return `${mk.delta >= 0 ? '+' : ''}${formatPx(mk.delta)}`
}
</script>

<template>
  <section class="panel-section control-section" data-testid="control-panel">
    <h2 class="section-title">
      <span class="step-no">2</span>
      改设定
      <span class="section-note">非法值只标在输入旁，画面保留上一次真实布局</span>
    </h2>

    <!-- 外层基准 -->
    <div class="control-group">
      <div class="control-group-title">外层基准 · 决定 rem / em / % 的基准值</div>

      <!-- 根字号 -->
      <div class="control-row" :id="`ctrl-${stageId}-root`" data-testid="ctrl-root">
        <div class="control-label">
          根字号
          <span class="key-hint">html font-size</span>
        </div>
        <div class="control-side">
          <span class="readout-chip">实测 <span class="measured">{{ formatPx(measured.root) }}</span>px</span>
        </div>
        <div class="control-body">
          <div class="range-wrap">
            <input
              type="range"
              :min="RANGE_LIMITS.rootFontSize.min"
              :max="RANGE_LIMITS.rootFontSize.max"
              :step="RANGE_LIMITS.rootFontSize.step"
              :value="config.rootFontSize"
              aria-label="根字号滑杆"
              data-testid="root-range"
              @pointerdown="startBatch('调整根字号', ['root'])"
              @focus="startBatch('调整根字号', ['root'])"
              @input="onRangeInput('rootFontSize', $event)"
              @change="emit('end-batch')"
            />
            <input
              class="number-input"
              type="number"
              :min="RANGE_LIMITS.rootFontSize.min"
              :max="RANGE_LIMITS.rootFontSize.max"
              :step="RANGE_LIMITS.rootFontSize.step"
              :value="config.rootFontSize"
              aria-label="根字号数值"
              data-testid="root-number"
              @focus="startBatch('调整根字号', ['root'])"
              @input="onNumberInput('rootFontSize', $event)"
              @blur="resetNumberOnBlur('rootFontSize', $event)"
            />
            <span class="unit-suffix">px</span>
          </div>
        </div>
      </div>

      <!-- 父框宽度 -->
      <div class="control-row" :id="`ctrl-${stageId}-pageWidth`" data-testid="ctrl-pageWidth">
        <div class="control-label">
          父框宽度
          <span class="key-hint">.page border-box</span>
        </div>
        <div class="control-side">
          <span class="readout-chip">卡片内容宽 <span class="measured">{{ formatPx(measured.width) }}</span>px</span>
          <span v-if="impactDelta('cardContentWidth')" class="impact-badge">受影响 {{ impactDelta('cardContentWidth') }}px</span>
        </div>
        <div class="control-body">
          <div class="range-wrap">
            <input
              type="range"
              :min="RANGE_LIMITS.pageWidth.min"
              :max="RANGE_LIMITS.pageWidth.max"
              :step="RANGE_LIMITS.pageWidth.step"
              :value="config.pageWidth"
              aria-label="父框宽度滑杆"
              data-testid="width-range"
              @pointerdown="startBatch('调整父框宽度', ['pageWidth'])"
              @focus="startBatch('调整父框宽度', ['pageWidth'])"
              @input="onRangeInput('pageWidth', $event)"
              @change="emit('end-batch')"
            />
            <input
              class="number-input"
              type="number"
              :min="RANGE_LIMITS.pageWidth.min"
              :max="RANGE_LIMITS.pageWidth.max"
              :step="RANGE_LIMITS.pageWidth.step"
              :value="config.pageWidth"
              aria-label="父框宽度数值"
              data-testid="width-number"
              @focus="startBatch('调整父框宽度', ['pageWidth'])"
              @input="onNumberInput('pageWidth', $event)"
              @blur="resetNumberOnBlur('pageWidth', $event)"
            />
            <span class="unit-suffix">px</span>
          </div>
        </div>
      </div>

      <!-- 卡片字号表达式 -->
      <div class="control-row" :id="`ctrl-${stageId}-cardFont`" data-testid="ctrl-cardFont">
        <div class="control-label">
          卡片字号写法
          <span class="key-hint">.card font-size · em/% 看根字号</span>
        </div>
        <div class="control-side">
          <span class="readout-chip">计算 <span class="measured">{{ formatPx(measured.cardFont) }}</span>px</span>
          <span v-if="impactDelta('cardFontPx')" class="impact-badge">受影响 {{ impactDelta('cardFontPx') }}px</span>
        </div>
        <div class="control-body">
          <ExprInput
            :model-value="config.cardFont"
            kind="cardFont"
            :context="context"
            placeholder="如 1.25em、24px、120%"
            test-id="expr-cardFont"
            @commit="(v) => emit('commit-expr', 'cardFont', v)"
          />
        </div>
      </div>
    </div>

    <!-- 内层 -->
    <div class="control-group">
      <div class="control-group-title">内层 .inner · 选中层的字号与水平留白</div>

      <div class="control-row" :id="`ctrl-${stageId}-innerFont`" data-testid="ctrl-innerFont">
        <div class="control-label">
          内层字号
          <span class="key-hint">font-size · em/% 看卡片字号</span>
        </div>
        <div class="control-side">
          <span class="readout-chip">计算 <span class="measured">{{ formatPx(measured.innerFont) }}</span>px</span>
          <span v-if="impactDelta('innerFontPx')" class="impact-badge">受影响 {{ impactDelta('innerFontPx') }}px</span>
        </div>
        <div class="control-body">
          <ExprInput
            :model-value="config.innerFont"
            kind="innerFont"
            :context="context"
            placeholder="如 1.5em、16px、120%、1em"
            test-id="expr-innerFont"
            @commit="(v) => emit('commit-expr', 'innerFont', v)"
          />
        </div>
      </div>

      <div class="control-row" :id="`ctrl-${stageId}-padLeft`" data-testid="ctrl-padLeft">
        <div class="control-label">
          <span style="color: var(--left)">左留白</span>
          <span class="key-hint">padding-left · em 看内层自己 / % 看卡片内容宽</span>
        </div>
        <div class="control-side">
          <span class="readout-chip" style="border-color: #bfdbfe">计算 <span class="measured" style="color: var(--left)">{{ formatPx(measured.padLeft) }}</span>px</span>
          <span v-if="impactDelta('padLeftPx')" class="impact-badge">受影响 {{ impactDelta('padLeftPx') }}px</span>
        </div>
        <div class="control-body">
          <ExprInput
            :model-value="config.padLeft"
            kind="pad"
            :context="context"
            placeholder="如 2rem、2em、32px、25%、2em + 8px"
            test-id="expr-padLeft"
            @commit="(v) => emit('commit-expr', 'padLeft', v)"
          />
        </div>
      </div>

      <div class="control-row" :id="`ctrl-${stageId}-padRight`" data-testid="ctrl-padRight">
        <div class="control-label">
          <span style="color: var(--right)">右留白</span>
          <span class="key-hint">padding-right · 规则同左</span>
        </div>
        <div class="control-side">
          <span class="readout-chip" style="border-color: #fed7aa">计算 <span class="measured" style="color: var(--right)">{{ formatPx(measured.padRight) }}</span>px</span>
          <span v-if="impactDelta('padRightPx')" class="impact-badge">受影响 {{ impactDelta('padRightPx') }}px</span>
        </div>
        <div class="control-body">
          <ExprInput
            :model-value="config.padRight"
            kind="pad"
            :context="context"
            placeholder="如 2rem、2em、32px、25%、calc(1rem + 16px)"
            test-id="expr-padRight"
            @commit="(v) => emit('commit-expr', 'padRight', v)"
          />
        </div>
      </div>
    </div>

    <!-- 内置案例 -->
    <div class="control-group">
      <div class="control-group-title">内置易错样式 · 一次载入多项，点撤销可整组恢复</div>
      <div class="preset-bar">
        <button
          v-for="p in ALL_PRESETS"
          :key="p.id"
          class="preset-btn"
          type="button"
          :data-testid="`panel-preset-${p.id}`"
          @click="emit('load-preset', p)"
        >
          <span class="code-tag">{{ p.code }}</span>
          {{ p.name }}
        </button>
      </div>
    </div>
  </section>
</template>

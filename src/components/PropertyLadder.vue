<script setup lang="ts">
import { computed } from 'vue'
import type { PropResolution, RankedDecl } from '../cascade/engine'
import { describeLoss } from '../cascade/engine'
import { specificityText } from '../cascade/selector'
import type { PropReport } from '../cascade/verify'

const props = defineProps<{
  resolution: PropResolution
  title: string
  hint?: string
  kind: 'color' | 'width' | 'style'
  report?: PropReport
  groupTitleOf: (ruleId: string) => string
}>()

const winner = computed<RankedDecl | null>(() => props.resolution.winner)

function swatchColor(value: string): string {
  // 仅用于色块展示；非颜色值返回空
  return props.kind === 'color' ? value : 'transparent'
}

function isColorValue(value: string): boolean {
  return props.kind === 'color'
}

function reportBadgeClass(): string {
  if (!props.report) return 'badge-muted'
  if (props.report.match === true) return 'badge-ok'
  if (props.report.match === false) return 'badge-bad'
  return 'badge-muted'
}

function reportBadgeText(): string {
  if (!props.report) return '实测等待中'
  if (props.report.match === true) return '引擎 = 浏览器 ✓'
  if (props.report.match === false) return '引擎与实测不符'
  return props.report.source === 'initial' ? '浏览器初始值' : '无声明'
}
</script>

<template>
  <section class="prop-block fade-up">
    <header class="prop-head">
      <span
        v-if="isColorValue(winner?.decl.value ?? resolution.inherited?.decl.value ?? '')"
        class="swatch"
        :style="{ background: swatchColor(winner?.decl.value ?? resolution.inherited?.decl.value ?? '') }"
      ></span>
      <h4 class="prop-title">{{ title }}</h4>
      <span class="badge" :class="reportBadgeClass()">{{ reportBadgeText() }}</span>
    </header>
    <p v-if="hint" class="prop-hint">{{ hint }}</p>

    <!-- 生效值 -->
    <div class="effective-line">
      <span class="effective-label">最终生效</span>
      <code class="effective-value">
        {{ winner ? winner.decl.value : resolution.inherited ? resolution.inherited.decl.value : '初始值（浏览器默认）' }}
      </code>
      <span v-if="winner" class="effective-from">
        来自 <code>{{ winner.rule.selector }}</code>
      </span>
      <span v-else-if="resolution.inherited" class="effective-from inherit">
        继承自外层「{{ resolution.inherited.nodeLabel }}」的
        <code>{{ resolution.inherited.rule.selector }}</code>
      </span>
    </div>

    <!-- 级联阶梯 -->
    <ol v-if="resolution.candidates.length" class="ladder">
      <li
        v-for="(cand, i) in resolution.candidates"
        :key="cand.key"
        class="ladder-row"
        :class="{ 'ladder-winner': i === 0 }"
      >
        <div class="ladder-rank">
          <span v-if="i === 0" class="rank-win">生效</span>
          <span v-else class="rank-lose">#{{ i + 1 }}</span>
        </div>
        <div class="ladder-body">
          <div class="ladder-rule-line">
            <code class="ladder-selector">{{ cand.rule.selector }}</code>
            <span v-if="cand.decl.important" class="badge badge-imp">!important</span>
            <span v-if="i === 0" class="badge badge-ok">最终生效</span>
            <span v-else class="badge badge-bad">命中但输掉</span>
          </div>
          <div class="ladder-decl">
            {{ cand.decl.prop }}: <b>{{ cand.decl.value }}</b>
            <span v-if="cand.decl.important" class="imp-text"> !important</span>
          </div>
          <div class="ladder-meta">
            <span>组：{{ groupTitleOf(cand.rule.id) }}</span>
            <span class="meta-spec">特异性 {{ specificityText(cand.specificity) }}</span>
            <span>样式表第 {{ cand.order + 1 }} 条</span>
            <span class="meta-rule-name">{{ cand.rule.title }}</span>
          </div>
          <div v-if="i !== 0 && winner" class="loss-reason">
            <span class="loss-icon">↳</span>{{ describeLoss(winner, cand) }}
          </div>
        </div>
        <span
          v-if="isColorValue(cand.decl.value)"
          class="swatch ladder-swatch"
          :style="{ background: swatchColor(cand.decl.value) }"
          :title="cand.decl.value"
        ></span>
      </li>
    </ol>

    <!-- 无本层声明：继承 / 初始 -->
    <div v-else class="ladder-empty">
      <template v-if="resolution.inherited">
        <div class="inherit-box">
          <span class="inherit-tag">继承来源</span>
          <div class="inherit-chain">
            <template v-for="(p, pi) in resolution.inherited.path" :key="pi">
              <span class="chain-node">{{ p }}</span>
              <span class="chain-arrow">→</span>
            </template>
            <span class="chain-node current">{{ resolution.inherited.nodeLabel }}（来源层）</span>
            <span class="chain-arrow">→</span>
            <span class="chain-node current">当前选中层</span>
          </div>
          <div class="inherit-rule">
            规则 <code>{{ resolution.inherited.rule.selector }}</code>（{{ resolution.inherited.rule.title }}）
            声明 <code>{{ resolution.inherited.decl.prop }}: {{ resolution.inherited.decl.value }}</code>，
            经继承到达当前元素。
          </div>
        </div>
      </template>
      <template v-else>
        当前元素没有任何规则声明该属性，也没有可继承的外层声明，使用浏览器初始值。
      </template>
    </div>

    <!-- 浏览器实测 -->
    <div v-if="report" class="browser-read">
      <span class="browser-tag">getComputedStyle 实测</span>
      <code>{{ report.browserRaw }}</code>
      <span v-if="report.match === true" class="browser-ok">与分析引擎判定一致</span>
      <span v-else-if="report.match === false" class="browser-bad">不一致，请检查引擎</span>
    </div>
  </section>
</template>

<style>
.prop-block {
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  padding: 12px 14px;
  background: var(--panel);
}
.prop-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.prop-title {
  font-size: 13.5px;
  font-weight: 800;
  flex: 1;
}
.prop-hint {
  font-size: 11.5px;
  color: var(--ink-3);
  margin-top: 3px;
}
.effective-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin: 9px 0 10px;
  padding: 8px 10px;
  background: var(--accent-soft);
  border: 1px solid #c7d2fe;
  border-radius: 8px;
}
.effective-label {
  font-size: 11px;
  font-weight: 800;
  color: var(--accent-ink);
  background: #fff;
  border-radius: 5px;
  padding: 2px 7px;
}
.effective-value {
  font-size: 13px;
  font-weight: 700;
  color: var(--accent-ink);
  background: transparent;
  border: none;
  padding: 0;
}
.effective-from {
  font-size: 11.5px;
  color: var(--ink-3);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.effective-from.inherit {
  color: var(--warn);
}
.ladder {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.ladder-row {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  border: 1px solid var(--line);
  border-radius: 9px;
  padding: 9px 11px;
  background: var(--panel-2);
  position: relative;
}
.ladder-row.ladder-winner {
  background: var(--ok-soft);
  border-color: #a7f3d0;
}
.ladder-rank {
  flex: none;
  width: 34px;
  display: flex;
  justify-content: center;
  padding-top: 2px;
}
.rank-win {
  font-size: 10.5px;
  font-weight: 900;
  color: #fff;
  background: var(--ok);
  border-radius: 6px;
  padding: 3px 6px;
}
.rank-lose {
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 700;
  color: var(--ink-4);
}
.ladder-body {
  min-width: 0;
  flex: 1;
}
.ladder-rule-line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.ladder-selector {
  font-size: 12px;
  font-weight: 800;
}
.ladder-decl {
  font-family: var(--mono);
  font-size: 12px;
  color: var(--ink-2);
  margin-top: 3px;
}
.imp-text {
  color: #be123c;
  font-weight: 800;
}
.ladder-meta {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--ink-3);
  margin-top: 4px;
}
.meta-spec {
  font-family: var(--mono);
}
.meta-rule-name {
  color: var(--ink-4);
}
.loss-reason {
  margin-top: 6px;
  font-size: 12px;
  color: var(--bad);
  background: rgba(220, 38, 38, 0.07);
  border-radius: 6px;
  padding: 5px 8px;
  line-height: 1.55;
}
.loss-icon {
  font-weight: 900;
  margin-right: 4px;
}
.ladder-swatch {
  margin-top: 3px;
}
.ladder-empty {
  border: 1px dashed var(--line-strong);
  border-radius: 9px;
  padding: 12px;
  font-size: 12.5px;
  color: var(--ink-3);
  line-height: 1.7;
}
.inherit-box {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.inherit-tag {
  align-self: flex-start;
  font-size: 10.5px;
  font-weight: 900;
  color: var(--warn);
  background: var(--warn-soft);
  border: 1px solid #fde68a;
  border-radius: 6px;
  padding: 2px 8px;
}
.inherit-chain {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  font-size: 11.5px;
}
.chain-node {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 2px 8px;
  color: var(--ink-2);
  font-weight: 600;
}
.chain-node.current {
  border-color: #fcd34d;
  background: var(--warn-soft);
  color: var(--warn);
}
.chain-arrow {
  color: var(--ink-4);
}
.inherit-rule {
  font-size: 12px;
  color: var(--ink-2);
}
.browser-read {
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px dashed var(--line);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: var(--ink-3);
}
.browser-tag {
  font-weight: 800;
  color: var(--ink-2);
}
.browser-ok {
  color: var(--ok);
  font-weight: 700;
}
.browser-bad {
  color: var(--bad);
  font-weight: 700;
}
</style>

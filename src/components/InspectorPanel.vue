<script setup lang="ts">
import { computed } from 'vue'
import type { Config, NodeStates, LonghandProp } from '../cascade/types'
import { TRACKED_PROPS } from '../cascade/types'
import { resolveNode } from '../cascade/engine'
import { paneReports } from '../cascade/verify'
import { getNodeDef, nodePath } from '../data/tree'
import { specificityText } from '../cascade/selector'
import PropertyLadder from './PropertyLadder.vue'

const props = defineProps<{
  config: Config
  nodeId: string
  states: NodeStates
  hoveredId?: string | null
  paneId: string
}>()

const nodeDef = computed(() => getNodeDef(props.nodeId))
const path = computed(() => nodePath(props.nodeId))

const resolution = computed(() =>
  resolveNode(props.config, props.nodeId, {
    states: props.states,
    hoveredId: props.hoveredId ?? null,
  }),
)

const report = computed(() => paneReports[props.paneId]?.[props.nodeId])

const groupTitleOf = (ruleId: string): string => {
  for (const g of props.config.groups) {
    if (g.rules.some((r) => r.id === ruleId)) return g.title
  }
  return '—'
}

function toggleState(key: 'active' | 'open'): void {
  const cur = props.states[props.nodeId] ?? { active: false, open: false }
  props.states[props.nodeId] = { ...cur, [key]: !cur[key] }
}
function isOn(key: 'active' | 'open'): boolean {
  return Boolean(props.states[props.nodeId]?.[key])
}

/** 某条规则在某个属性上的排位状态：win / lose / none（未声明该属性） */
function rulePropStatus(ruleId: string, prop: LonghandProp): 'win' | 'lose' | 'none' {
  const pr = resolution.value.props[prop]
  const idx = pr.candidates.findIndex((c) => c.rule.id === ruleId)
  if (idx === -1) return 'none'
  return idx === 0 ? 'win' : 'lose'
}

const propMeta: Array<{ prop: LonghandProp; title: string; kind: 'color' | 'width' | 'style'; borderGroup?: boolean }> = [
  { prop: 'color', title: '前景文字 color', kind: 'color' },
  { prop: 'background-color', title: '底色 background-color', kind: 'color' },
  { prop: 'border-color', title: '边线 · 颜色 border-color', kind: 'color', borderGroup: true },
  { prop: 'border-width', title: '边线 · 宽度 border-width', kind: 'width', borderGroup: true },
  { prop: 'border-style', title: '边线 · 样式 border-style', kind: 'style', borderGroup: true },
]

const declaredProps = (ruleId: string): LonghandProp[] => {
  const rule = props.config.groups.flatMap((g) => g.rules).find((r) => r.id === ruleId)
  if (!rule) return []
  return TRACKED_PROPS.filter((p) => rule.decls.some((d) => d.prop === p))
}
</script>

<template>
  <aside class="inspector">
    <!-- 选中节点头 -->
    <header class="insp-head panel">
      <div class="insp-crumb">
        <template v-for="(p, i) in path" :key="i">
          <span class="crumb">{{ p }}</span>
          <span v-if="i < path.length - 1" class="crumb-sep">/</span>
        </template>
      </div>
      <div class="insp-title-row">
        <h2>{{ nodeDef?.label ?? nodeId }}</h2>
        <code class="insp-tag">&lt;{{ nodeDef?.tag }}&gt;</code>
      </div>
      <div class="insp-classes">
        <code v-for="c in nodeDef?.classes ?? []" :key="c" class="insp-class">.{{ c }}</code>
        <code v-if="isOn('active')" class="insp-class state">.is-active</code>
        <code v-if="isOn('open')" class="insp-class state">.is-open</code>
        <code v-if="props.hoveredId === nodeId" class="insp-class state">.is-hover（:hover）</code>
      </div>
      <div v-if="nodeDef?.controls?.length" class="insp-state-actions">
        <button
          v-if="nodeDef.controls.includes('active')"
          type="button"
          class="btn btn-sm"
          :class="{ 'btn-primary': isOn('active') }"
          @click="toggleState('active')"
        >
          {{ isOn('active') ? '● 激活态已开（点击关闭）' : '○ 打开激活态 is-active' }}
        </button>
        <button
          v-if="nodeDef.controls.includes('open')"
          type="button"
          class="btn btn-sm"
          :class="{ 'btn-primary': isOn('open') }"
          @click="toggleState('open')"
        >
          {{ isOn('open') ? '● 展开态已开（点击收起）' : '○ 打开展开态 is-open' }}
        </button>
      </div>
      <p class="insp-tip">
        点击左侧任意一层卡片即可切换检查目标；状态按钮与预览里的按钮共用同一份状态，切换后所有阶梯立即重算。
      </p>
    </header>

    <!-- 逐属性级联结果 -->
    <div class="prop-stack">
      <template v-for="meta in propMeta" :key="meta.prop">
        <h3 v-if="meta.borderGroup && meta.prop === 'border-color'" class="group-subtitle">
          边线 border（三个长手属性分别比较）
        </h3>
        <PropertyLadder
          :resolution="resolution.props[meta.prop]"
          :title="meta.title"
          :kind="meta.kind"
          :report="report?.[meta.prop]"
          :group-title-of="groupTitleOf"
        />
      </template>
    </div>

    <!-- 规则与当前元素的关系三分类 -->
    <section class="relations panel">
      <h3 class="relations-title">规则与当前层的关系</h3>

      <div class="rel-section">
        <div class="rel-head rel-head-hit">
          <span class="rel-count">{{ resolution.matchedRules.length }}</span>
          <span>命中当前层、进入比较的规则</span>
        </div>
        <ul class="rel-list">
          <li v-for="m in resolution.matchedRules" :key="m.rule.id" class="rel-item">
            <div class="rel-main">
              <code class="rel-selector">{{ m.rule.selector }}</code>
              <span class="rel-title">{{ m.rule.title }}</span>
              <span class="rel-meta">{{ m.groupTitle }} · 特异性 {{ specificityText(m.specificity) }} · 第 {{ m.order + 1 }} 条</span>
            </div>
            <div class="rel-prop-marks">
              <span
                v-for="p in declaredProps(m.rule.id)"
                :key="p"
                class="prop-mark"
                :class="`mark-${rulePropStatus(m.rule.id, p)}`"
                :title="`${p}: ${rulePropStatus(m.rule.id, p) === 'win' ? '该属性最终生效' : '命中但在该属性上输掉'}`"
              >
                {{ p.replace('border-', 'b-').replace('background-', 'bg-') }}
                <b>{{ rulePropStatus(m.rule.id, p) === 'win' ? '胜' : '负' }}</b>
              </span>
            </div>
          </li>
        </ul>
      </div>

      <details class="rel-section rel-details">
        <summary class="rel-head rel-head-miss">
          <span class="rel-count">{{ resolution.nonMatching.length }}</span>
          <span>选择器未命中、根本没参与比较的规则</span>
          <span class="details-toggle">展开原因 ▾</span>
        </summary>
        <ul class="rel-list">
          <li v-for="n in resolution.nonMatching" :key="n.rule.id" class="rel-item rel-miss-item">
            <div class="rel-main">
              <code class="rel-selector">{{ n.rule.selector }}</code>
              <span class="rel-title">{{ n.rule.title }}</span>
              <span class="rel-reason">未命中原因：{{ n.reason }}</span>
            </div>
          </li>
          <li v-if="!resolution.nonMatching.length" class="rel-empty">当前启用规则全部命中。</li>
        </ul>
      </details>

      <details class="rel-section rel-details">
        <summary class="rel-head rel-head-off">
          <span class="rel-count">{{ resolution.disabled.length }}</span>
          <span>已关闭、不进样式表的规则</span>
          <span class="details-toggle">查看 ▾</span>
        </summary>
        <ul class="rel-list">
          <li v-for="d in resolution.disabled" :key="d.rule.id" class="rel-item rel-off-item">
            <div class="rel-main">
              <code class="rel-selector">{{ d.rule.selector }}</code>
              <span class="rel-title">{{ d.rule.title }}</span>
              <span class="rel-reason">{{ d.groupDisabled ? `所在组「${d.groupTitle}」被整组关闭` : '单条规则被关闭' }}</span>
            </div>
          </li>
          <li v-if="!resolution.disabled.length" class="rel-empty">没有关闭的规则。</li>
        </ul>
      </details>
    </section>
  </aside>
</template>

<style>
.inspector {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.insp-head {
  padding: 14px 16px;
}
.insp-crumb {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  font-size: 11.5px;
  color: var(--ink-3);
  margin-bottom: 8px;
}
.crumb-sep {
  color: var(--ink-4);
}
.insp-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.insp-title-row h2 {
  font-size: 18px;
  font-weight: 900;
  letter-spacing: -0.01em;
}
.insp-tag {
  font-size: 11px;
}
.insp-classes {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 9px;
}
.insp-class {
  font-size: 11.5px;
  background: #f1f5f9;
  color: var(--ink-2);
}
.insp-class.state {
  background: var(--accent-soft);
  border-color: #c7d2fe;
  color: var(--accent-ink);
}
.insp-state-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 11px;
}
.insp-tip {
  margin-top: 10px;
  font-size: 11.5px;
  color: var(--ink-3);
  line-height: 1.6;
}
.prop-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.group-subtitle {
  font-size: 12px;
  font-weight: 900;
  color: var(--ink-2);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 4px 2px 0;
}
.relations {
  padding: 14px 16px;
}
.relations-title {
  font-size: 14px;
  font-weight: 900;
  margin-bottom: 10px;
}
.rel-section {
  margin-bottom: 10px;
}
.rel-section:last-child {
  margin-bottom: 0;
}
.rel-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  font-weight: 800;
  color: var(--ink-2);
  list-style: none;
  cursor: default;
  padding: 4px 0;
}
details.rel-details summary {
  cursor: pointer;
  user-select: none;
}
.details-toggle {
  margin-left: auto;
  font-size: 11px;
  font-weight: 600;
  color: var(--ink-4);
}
.rel-count {
  min-width: 22px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 800;
  background: #f1f5f9;
  color: var(--ink-2);
}
.rel-head-hit .rel-count {
  background: var(--ok-soft);
  color: var(--ok);
}
.rel-head-miss .rel-count {
  background: var(--bad-soft);
  color: var(--bad);
}
.rel-head-off .rel-count {
  background: #f1f5f9;
  color: var(--ink-4);
}
.rel-list {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rel-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 8px 10px;
  background: var(--panel-2);
}
.rel-miss-item {
  background: #fffafa;
  border-color: #fee2e2;
}
.rel-off-item {
  opacity: 0.7;
}
.rel-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.rel-selector {
  font-size: 11.5px;
  font-weight: 700;
  align-self: flex-start;
}
.rel-title {
  font-size: 12px;
  font-weight: 700;
}
.rel-meta {
  font-size: 11px;
  color: var(--ink-3);
}
.rel-reason {
  font-size: 11.5px;
  color: var(--bad);
  line-height: 1.55;
}
.rel-off-item .rel-reason {
  color: var(--ink-4);
}
.rel-empty {
  font-size: 12px;
  color: var(--ink-4);
  padding: 6px 2px;
}
.rel-prop-marks {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  justify-content: flex-end;
  flex: none;
  max-width: 220px;
}
.prop-mark {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-family: var(--mono);
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: #fff;
  color: var(--ink-3);
}
.prop-mark b {
  font-weight: 900;
}
.mark-win {
  background: var(--ok-soft);
  border-color: #a7f3d0;
  color: var(--ok);
}
.mark-lose {
  background: var(--bad-soft);
  border-color: #fecaca;
  color: var(--bad);
}
.mark-none {
  display: none;
}
</style>

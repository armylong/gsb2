<script setup lang="ts">
import type { NodeDef } from '../data/tree'
import type { NodeStates } from '../cascade/types'

const props = defineProps<{
  node: NodeDef
  states: NodeStates
  selectedId: string | null
}>()

const emit = defineEmits<{
  (e: 'select', id: string): void
}>()

function onClick(event: MouseEvent): void {
  // 每层节点自己接管点击，阻止冒泡到外层卡片，避免选中外层
  event.stopPropagation()
  emit('select', props.node.id)
}

function toggleState(key: 'active' | 'open'): void {
  const cur = props.states[props.node.id] ?? { active: false, open: false }
  props.states[props.node.id] = { ...cur, [key]: !cur[key] }
}

function isOn(key: 'active' | 'open'): boolean {
  return Boolean(props.states[props.node.id]?.[key])
}

/** 详情节点只在所属卡片 open 时显示 */
function isDetailHidden(): boolean {
  return props.node.id === 'detail' && !props.states['card']?.open
}

function classList(): string[] {
  const classes = ['pp-node', `pp-shape-${props.node.shape ?? 'text'}`]
  classes.push(...props.node.classes)
  if (props.selectedId === props.node.id) classes.push('pp-selected')
  const st = props.states[props.node.id]
  if (st?.active) classes.push('is-active')
  if (st?.open) classes.push('is-open')
  return classes
}
</script>

<template>
  <component
    :is="node.tag"
    :data-node-id="node.id"
    :id="node.domId"
    :class="classList()"
    :style="isDetailHidden() ? { display: 'none' } : undefined"
    @click="onClick"
  >
    <!-- 盒状层：层名 + 类名 + 状态开关 -->
    <div v-if="node.shape === 'box'" class="pp-bar" @click.stop>
      <span class="pp-bar-dot" :data-layer="node.id"></span>
      <span class="pp-bar-label">{{ node.label }}</span>
      <code class="pp-bar-class">.{{ node.classes.join(' .') }}</code>
      <span class="pp-bar-actions">
        <button
          v-if="node.controls?.includes('active')"
          type="button"
          class="pp-state-btn"
          :class="{ 'pp-state-on': isOn('active') }"
          :data-test="`toggle-active-${node.id}`"
          @click.stop="toggleState('active')"
        >
          <span class="pp-state-led"></span>
          激活 is-active{{ isOn('active') ? ' · 开' : '' }}
        </button>
        <button
          v-if="node.controls?.includes('open')"
          type="button"
          class="pp-state-btn"
          :class="{ 'pp-state-on': isOn('open') }"
          :data-test="`toggle-open-${node.id}`"
          @click.stop="toggleState('open')"
        >
          <span class="pp-state-led"></span>
          展开 is-open{{ isOn('open') ? ' · 开' : '' }}
        </button>
      </span>
    </div>

    <!-- 纯文本/标签内容 -->
    <template v-if="node.text !== undefined">{{ node.text }}</template>

    <!-- 递归子层 -->
    <NodeView
      v-for="child in node.children"
      :key="child.id"
      :node="child"
      :states="states"
      :selected-id="selectedId"
      @select="(id) => emit('select', id)"
    />
  </component>
</template>

<style>
/* 预览树的纯结构布局：只控制间距/排版/选中描边，绝不设置 color/background/border，
   追踪的三个属性全部来自注入的规则样式表，保证分析与浏览器同源。 */
.pp-node {
  position: relative;
  min-width: 0;
}
.pp-shape-box {
  padding: 14px 16px;
  border-radius: 12px;
}
.pp-shape-box[data-node-id="stage"] {
  padding: 0;
  border-radius: 0;
}
.pp-shape-box[data-node-id="page"] {
  padding: 18px;
}
.pp-shape-box[data-node-id="page-head"] {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 0 2px 12px;
}
.pp-shape-box[data-node-id="card"] {
  padding: 0;
  border-radius: 14px;
}
.pp-shape-box[data-node-id="card-head"] {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 16px 10px;
}
.pp-shape-box[data-node-id="card-body"] {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 2px 16px 16px;
}
.pp-shape-box[data-node-id="frame"] {
  padding: 12px 14px;
  margin-top: 2px;
  border-radius: 10px;
}
.pp-shape-text {
  font-size: 14px;
  line-height: 1.7;
}
.pp-shape-text[data-node-id="page-title"] {
  font-size: 19px;
  font-weight: 800;
  letter-spacing: 0.01em;
}
.pp-shape-text[data-node-id="card-title"] {
  font-size: 16px;
  font-weight: 800;
  line-height: 1.4;
}
.pp-shape-text[data-node-id="frame-title"] {
  font-size: 13px;
  font-weight: 800;
  margin-bottom: 4px;
  letter-spacing: 0.04em;
}
.pp-shape-text[data-node-id="frame-text"] {
  font-size: 13px;
  line-height: 1.65;
}
.pp-shape-text[data-node-id="detail"] {
  font-size: 13px;
  line-height: 1.7;
  padding: 10px 12px;
  border-radius: 8px;
  background-image: linear-gradient(90deg, rgba(79, 70, 229, 0.06), rgba(79, 70, 229, 0.02));
}
.pp-shape-inline {
  display: inline-block;
  font-size: 11px;
  font-weight: 700;
  padding: 2px 9px;
  border-radius: 999px;
  line-height: 1.6;
  white-space: nowrap;
}
.pp-shape-inline[data-node-id="page-meta"] {
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(100, 116, 139, 0.12);
}
.pp-shape-inline[data-node-id="frame-tag"] {
  margin-top: 2px;
  font-family: var(--mono);
}

/* 层名条 */
.pp-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  user-select: none;
}
.pp-shape-box[data-node-id="card"] > .pp-bar {
  margin: 0;
  padding: 10px 14px;
  border-radius: 14px 14px 0 0;
}
.pp-bar-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ink-4);
  flex: none;
}
.pp-bar-dot[data-layer="page"] {
  background: #0f766e;
}
.pp-bar-dot[data-layer="card"] {
  background: #e11d48;
}
.pp-bar-dot[data-layer="frame"] {
  background: #7c3aed;
}
.pp-bar-label {
  font-size: 12px;
  font-weight: 800;
  color: var(--ink-2);
  letter-spacing: 0.02em;
}
.pp-bar-class {
  font-size: 10.5px;
  padding: 1px 6px;
}
.pp-bar-actions {
  margin-left: auto;
  display: inline-flex;
  gap: 6px;
  flex-wrap: wrap;
}
.pp-state-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 700;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--line-strong);
  background: rgba(255, 255, 255, 0.85);
  color: var(--ink-3);
  transition: all 0.15s ease;
}
.pp-state-btn:hover {
  border-color: var(--accent);
  color: var(--accent-ink);
}
.pp-state-led {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #cbd5e1;
}
.pp-state-on {
  background: var(--accent-soft);
  border-color: #a5b4fc;
  color: var(--accent-ink);
}
.pp-state-on .pp-state-led {
  background: var(--accent);
  box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.18);
}

/* 选中描边：outline 不属于追踪的 border 属性 */
.pp-node.pp-selected {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
  z-index: 2;
}
.pp-node.pp-selected > .pp-bar::after {
  content: '选中';
  font-size: 10px;
  font-weight: 800;
  color: #fff;
  background: var(--accent);
  border-radius: 4px;
  padding: 1px 6px;
  margin-left: 2px;
}
</style>

<script setup lang="ts">
import { ref } from 'vue'
import type { Config, NodeStates } from '../cascade/types'
import { matchRuleSelector, selectorSpecificity, specificityText } from '../cascade/selector'
import { TREE_INDEX } from '../data/tree'

const props = withDefaults(
  defineProps<{
    config: Config
    selectedId?: string | null
    states?: NodeStates
    hoveredId?: string | null
    /** 是否显示每条规则的命中状态点（需要选中节点） */
    showMatchStatus?: boolean
  }>(),
  { selectedId: null, states: () => ({}), hoveredId: null, showMatchStatus: true },
)

const dragGroupId = ref<string | null>(null)
const dragOverId = ref<string | null>(null)

function matchStatus(selector: string, ruleEnabled: boolean, groupEnabled: boolean): 'hit' | 'miss' | 'off' {
  if (!ruleEnabled || !groupEnabled) return 'off'
  if (!props.selectedId) return 'off'
  const outcome = matchRuleSelector(selector, props.selectedId, TREE_INDEX, {
    states: props.states ?? {},
    hoveredId: props.hoveredId ?? null,
  })
  return outcome.matches ? 'hit' : 'miss'
}

function specOf(selector: string): string {
  // 逗号列表取最高特异性展示
  const parts = selector.split(',').map((s) => specificityText(selectorSpecificity(s.trim())))
  return parts.length > 1 ? `max ${parts[0]}` : parts[0]
}

function moveGroup(index: number, delta: number): void {
  const target = index + delta
  const groups = props.config.groups
  if (target < 0 || target >= groups.length) return
  const [item] = groups.splice(index, 1)
  groups.splice(target, 0, item)
}

function onDragStart(event: DragEvent, groupId: string): void {
  dragGroupId.value = groupId
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', groupId)
  }
}

function onDragOver(event: DragEvent, groupId: string): void {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dragOverId.value = groupId
}

function onDrop(event: DragEvent, targetId: string): void {
  event.preventDefault()
  const fromId = dragGroupId.value ?? event.dataTransfer?.getData('text/plain')
  dragGroupId.value = null
  dragOverId.value = null
  if (!fromId || fromId === targetId) return
  const groups = props.config.groups
  const from = groups.findIndex((g) => g.id === fromId)
  const to = groups.findIndex((g) => g.id === targetId)
  if (from < 0 || to < 0) return
  const [item] = groups.splice(from, 1)
  groups.splice(to, 0, item)
}

function onDragEnd(): void {
  dragGroupId.value = null
  dragOverId.value = null
}

function ruleCount(enabledOnly: boolean): number {
  return props.config.groups.reduce(
    (n, g) => n + g.rules.filter((r) => !enabledOnly || (g.enabled && r.enabled)).length,
    0,
  )
}
</script>

<template>
  <div class="board">
    <div class="board-head">
      <div>
        <h3 class="board-title">
          规则组与顺序
          <span class="board-count">{{ ruleCount(true) }} / {{ ruleCount(false) }} 条生效</span>
        </h3>
        <p class="board-hint">
          数组顺序就是样式表顺序：拖动 <span class="drag-grip">⠿</span> 或用 ↑↓ 换组；开关整组或单条规则。
          <span v-if="selectedId" class="board-hint-dot">
            <i class="status-dot hit"></i>命中当前选中层
            <i class="status-dot miss"></i>未命中
            <i class="status-dot off"></i>已关闭
          </span>
        </p>
      </div>
    </div>

    <div class="group-list">
      <section
        v-for="(group, gi) in config.groups"
        :key="group.id"
        class="group-card"
        :class="{
          'group-off': !group.enabled,
          'group-dragging': dragGroupId === group.id,
          'group-dragover': dragOverId === group.id && dragGroupId !== group.id,
        }"
        draggable="true"
        @dragstart="onDragStart($event, group.id)"
        @dragover="onDragOver($event, group.id)"
        @drop="onDrop($event, group.id)"
        @dragend="onDragEnd"
      >
        <header class="group-head">
          <span class="drag-grip" title="拖动排序">⠿</span>
          <label class="switch" :title="group.enabled ? '关闭整组' : '开启整组'">
            <input type="checkbox" v-model="group.enabled" :data-group-id="group.id" />
            <span class="track"><span class="thumb"></span></span>
          </label>
          <div class="group-title-wrap">
            <div class="group-title-row">
              <span class="group-order">#{{ gi + 1 }}</span>
              <h4>{{ group.title }}</h4>
              <span v-if="!group.enabled" class="badge badge-muted">整组已关</span>
            </div>
            <p v-if="group.caption" class="group-caption">{{ group.caption }}</p>
          </div>
          <div class="group-move">
            <button type="button" class="move-btn" :disabled="gi === 0" title="上移" @click="moveGroup(gi, -1)">↑</button>
            <button type="button" class="move-btn" :disabled="gi === config.groups.length - 1" title="下移" @click="moveGroup(gi, 1)">↓</button>
          </div>
        </header>

        <ul class="rule-list">
          <li
            v-for="rule in group.rules"
            :key="rule.id"
            class="rule-row"
            :class="{ 'rule-off': !rule.enabled || !group.enabled }"
          >
            <label class="switch rule-switch" :title="rule.enabled ? '关闭这条规则' : '开启这条规则'">
              <input type="checkbox" v-model="rule.enabled" :data-rule-id="rule.id" />
              <span class="track"><span class="thumb"></span></span>
            </label>
            <span
              v-if="showMatchStatus && selectedId"
              class="status-dot"
              :class="matchStatus(rule.selector, rule.enabled, group.enabled)"
              :title="matchStatus(rule.selector, rule.enabled, group.enabled) === 'hit' ? '选择器命中当前选中节点' : '选择器未命中当前选中节点'"
            ></span>
            <div class="rule-body">
              <div class="rule-top">
                <code class="rule-selector">{{ rule.selector }}</code>
                <span v-if="rule.css.includes('!important')" class="badge badge-imp">!important</span>
                <span class="badge badge-spec" :title="'特异性 (ID, 类, 类型)'">{{ specOf(rule.selector) }}</span>
              </div>
              <div class="rule-css">{{ rule.css }}</div>
              <div class="rule-name">{{ rule.title }}</div>
              <p v-if="rule.note" class="rule-note">{{ rule.note }}</p>
            </div>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

<style>
.board {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.board-head h3.board-title {
  font-size: 15px;
  font-weight: 800;
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.board-count {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-3);
}
.board-hint {
  margin-top: 3px;
  font-size: 12px;
  color: var(--ink-3);
  line-height: 1.6;
}
.board-hint-dot {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: 8px;
}
.status-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  display: inline-block;
  flex: none;
}
.status-dot.hit {
  background: var(--ok);
  box-shadow: 0 0 0 3px rgba(5, 150, 105, 0.15);
}
.status-dot.miss {
  background: var(--bad);
  box-shadow: 0 0 0 3px rgba(220, 38, 38, 0.12);
}
.status-dot.off {
  background: #cbd5e1;
}
.drag-grip {
  cursor: grab;
  color: var(--ink-4);
  font-size: 16px;
  line-height: 1;
  padding: 2px;
  user-select: none;
}
.drag-grip:active {
  cursor: grabbing;
}
.group-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.group-card {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, opacity 0.15s ease;
}
.group-card.group-off {
  opacity: 0.62;
  background: var(--panel-2);
}
.group-card.group-dragging {
  opacity: 0.5;
  border-style: dashed;
}
.group-card.group-dragover {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.14);
}
.group-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  background: linear-gradient(180deg, #fbfcff, #f6f7fd);
  border-bottom: 1px solid var(--line);
}
.group-off .group-head {
  background: #f1f5f9;
}
.group-title-wrap {
  min-width: 0;
  flex: 1;
}
.group-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.group-order {
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 700;
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-radius: 6px;
  padding: 2px 6px;
}
.group-title-row h4 {
  font-size: 13.5px;
  font-weight: 800;
}
.group-caption {
  font-size: 11.5px;
  color: var(--ink-3);
  margin-top: 2px;
}
.group-move {
  display: flex;
  gap: 4px;
}
.move-btn {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  border: 1px solid var(--line-strong);
  background: #fff;
  color: var(--ink-2);
  font-size: 14px;
  font-weight: 700;
  line-height: 1;
  transition: all 0.12s ease;
}
.move-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}
.move-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.rule-list {
  list-style: none;
  margin: 0;
  padding: 6px 14px 10px;
  display: flex;
  flex-direction: column;
}
.rule-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 1px dashed var(--line);
}
.rule-row:last-child {
  border-bottom: none;
}
.rule-row.rule-off .rule-body {
  opacity: 0.55;
}
.rule-switch {
  margin-top: 2px;
}
.rule-row > .status-dot {
  margin-top: 7px;
}
.rule-body {
  min-width: 0;
  flex: 1;
}
.rule-top {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.rule-selector {
  font-size: 12px;
  font-weight: 700;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rule-css {
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--ink-2);
  margin-top: 4px;
  word-break: break-all;
}
.rule-name {
  font-size: 12px;
  font-weight: 700;
  color: var(--ink);
  margin-top: 5px;
}
.rule-note {
  font-size: 12px;
  color: var(--ink-3);
  line-height: 1.65;
  margin-top: 3px;
}
</style>

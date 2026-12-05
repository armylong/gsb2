<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Config, NodeStates } from '../cascade/types'
import { buildStyleCss } from '../cascade/engine'
import { verifyPane } from '../cascade/verify'
import { TREE } from '../data/tree'
import NodeView from './NodeView.vue'

const treeRoot = TREE

const props = withDefaults(
  defineProps<{
    config: Config
    paneId: string
    selectedId?: string | null
    states: NodeStates
    hoveredId?: string | null
  }>(),
  { selectedId: null, hoveredId: null },
)

const emit = defineEmits<{
  (e: 'select', id: string): void
  (e: 'hover-change', id: string | null): void
}>()

const rootEl = ref<HTMLElement | null>(null)
// 模板里不允许 <style> 副作用标签，改为命令式创建并挂到窗格根内
const styleEl = document.createElement('style')
styleEl.setAttribute('data-cascade-generated', props.paneId)

/** 所有规则选择器统一加的作用域前缀：只作用于本窗格根内部 */
const scope = computed(() => `[data-pane-id="${props.paneId}"]`)
const css = computed(() => buildStyleCss(props.config, scope.value))

function syncStyle(): void {
  styleEl.textContent = css.value
}

watch(css, syncStyle)

let verifyQueued = false
function scheduleVerify(): void {
  if (verifyQueued) return
  verifyQueued = true
  requestAnimationFrame(() => {
    verifyQueued = false
    if (rootEl.value) {
      void verifyPane(props.paneId, rootEl.value, props.config, props.states, props.hoveredId)
    }
  })
}

watch(
  [css, () => props.states, () => props.hoveredId],
  () => scheduleVerify(),
  { deep: true },
)

onMounted(() => {
  syncStyle()
  rootEl.value?.appendChild(styleEl)
  scheduleVerify()
})

onBeforeUnmount(() => {
  styleEl.remove()
})

/** 供样例核验等外部逻辑读取真实 DOM */
function getRoot(): HTMLElement | null {
  return rootEl.value
}
defineExpose({ getRoot })

function onMouseOver(event: MouseEvent): void {
  const target = event.target as HTMLElement | null
  const nodeEl = target?.closest?.('[data-node-id]') as HTMLElement | null
  emit('hover-change', nodeEl?.dataset.nodeId ?? null)
}

function onMouseLeave(): void {
  emit('hover-change', null)
}
</script>

<template>
  <div ref="rootEl" class="pp-pane" :data-pane-id="paneId">
    <div class="pp-canvas" @mouseover="onMouseOver" @mouseleave="onMouseLeave">
      <NodeView
        :node="treeRoot"
        :states="states"
        :selected-id="selectedId"
        @select="(id) => emit('select', id)"
      />
    </div>
  </div>
</template>

<style>
.pp-pane {
  position: relative;
  border-radius: 12px;
}
.pp-canvas {
  position: relative;
  padding: 26px 24px 22px;
  border-radius: 12px;
  min-height: 560px;
  overflow: auto;
  background-color: #f6f7fc;
  background-image: radial-gradient(#d7ddef 1px, transparent 1px);
  background-size: 18px 18px;
  border: 1px solid var(--line);
}
.pp-pane[data-pane-id='compare-a'] .pp-canvas,
.pp-pane[data-pane-id='compare-b'] .pp-canvas {
  min-height: 520px;
}
</style>

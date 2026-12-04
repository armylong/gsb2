<script setup lang="ts">
import { computed, provide, ref, watch } from 'vue'
import { createPanelStore } from '../panelStore'
import { useLayer } from '../useLayer'
import ConfigEditor from './ConfigEditor.vue'
import DemoCard from './DemoCard.vue'
import FlowDiagram from './FlowDiagram.vue'
import InnerButton from './InnerButton.vue'
import OperationLog from './OperationLog.vue'

const props = defineProps<{ name: string }>()

// 每个示例一套独立的 store：配置、记录互不影响
const store = createPanelStore(props.name)
provide('panelStore', store)

const rootEl = ref<HTMLElement | null>(null)
useLayer(rootEl, 'panel', '（面板）', store)
watch(rootEl, (el) => store.setRoot(el))

const plainBtn = ref<HTMLElement | null>(null)
useLayer(plainBtn, 'control', '普通卡片', store)

const linkEl = ref<HTMLElement | null>(null)
useLayer(linkEl, 'control', '链接卡片', store)

const selectedOp = computed(
  () =>
    store.state.operations.find((o) => o.id === store.state.selectedOpId) ??
    store.state.operations[0],
)

defineExpose({ store })
</script>

<template>
  <section
    class="panel"
    ref="rootEl"
    data-layer="panel"
    @pointerdown.capture="store.noteInput('指针')"
    @keydown.capture="store.noteInput('键盘')"
  >
    <header class="panel-head">
      <h2>{{ name }}</h2>
      <div class="panel-actions">
        <button @click="store.replay()" :disabled="!store.state.operations.length">
          ⟳ 重演上次操作
        </button>
        <button @click="store.reset()">↺ 恢复起始样例</button>
      </div>
    </header>

    <ConfigEditor :store="store" />

    <div class="cards">
      <DemoCard v-if="store.state.cardPresent" :store="store" name="普通卡片">
        <button type="button" ref="plainBtn" data-layer="control">收藏 ★</button>
      </DemoCard>

      <DemoCard :store="store" name="组件卡片">
        <InnerButton />
      </DemoCard>

      <DemoCard :store="store" name="链接卡片">
        <a href="#link-demo" ref="linkEl" data-layer="control">收藏链接 →</a>
      </DemoCard>
    </div>

    <div class="card-tools">
      <button @click="store.toggleCard()">
        {{ store.state.cardPresent ? '✂ 把普通卡片从页面移走' : '↩ 把普通卡片放回页面' }}
      </button>
      <span class="hint">
        移走再放回会重新挂载元素、重新注册监听器：之前用掉的「只收一次」会再次生效，点普通卡片验证。
      </span>
    </div>

    <FlowDiagram :op="selectedOp" />
    <OperationLog :store="store" />
  </section>
</template>

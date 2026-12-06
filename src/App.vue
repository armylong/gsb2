<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import FlatPaper from './components/FlatPaper.vue'
import BoxStage from './components/BoxStage.vue'
import ControlDeck from './components/ControlDeck.vue'
import PrintSheet from './components/PrintSheet.vue'
import { useStudio, SAMPLE_LIST } from './store/studio'
import { useLayout } from './composables/useLayout'
import { itemLabel } from './core/geometry'

const studio = useStudio()
const layout = useLayout()
const { state } = studio

const showDeck = ref(true)

const sampleNotes = computed(() => SAMPLE_LIST)

const selectedText = computed(() => {
  const ring = layout.selectedRing.value
  const item = layout.selectedItem.value
  if (!ring || !item) return null
  return { ring, item }
})

function onSample(id: string): void {
  studio.loadSample(id)
}

function openPrint(): void {
  studio.setTab('print')
}

function backToStudio(): void {
  studio.setTab('studio')
}

function onKey(ev: KeyboardEvent): void {
  if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement) return
  if (ev.key === 'ArrowLeft') {
    studio.rotateBy(-8)
    ev.preventDefault()
  } else if (ev.key === 'ArrowRight') {
    studio.rotateBy(8)
    ev.preventDefault()
  } else if (ev.key.toLowerCase() === 'b') {
    studio.setBack(!state.back)
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey)
})

watch(
  () => state.tab,
  (tab) => {
    document.documentElement.dataset.tab = tab
  },
  { immediate: true },
)
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <div class="brand">
        <span class="logo">纸圈</span>
        <div>
          <h1>贴圈预览工作台</h1>
          <p class="muted tiny">直筒纸盒 · 纸面与筒面同步 · 1:1 可打印</p>
        </div>
      </div>

      <nav class="tabs">
        <button class="tab" :class="{ on: state.tab === 'studio' }" @click="backToStudio">编辑与预览</button>
        <button class="tab" :class="{ on: state.tab === 'print' }" @click="openPrint">打印展开稿</button>
      </nav>

      <div class="sample-switch">
        <span class="field-label tight">虚构样品</span>
        <select :value="state.sampleId" @change="onSample(($event.target as HTMLSelectElement).value)">
          <option v-for="sample in sampleNotes" :key="sample.id" :value="sample.id">
            {{ sample.name }}
          </option>
        </select>
        <button class="icon-btn ghost" title="恢复样例初始纸面" @click="studio.resetSample()">恢复样例</button>
      </div>
    </header>

    <main v-if="state.tab === 'studio'" class="studio">
      <section class="workspace">
        <div class="paper-side">
          <FlatPaper />
          <p class="sample-note">
            <strong>{{ state.sampleName }}</strong>
            — {{ state.note }}
            <button class="inline-check" @click="studio.focusSeam()">跨缝样例检查</button>
          </p>
        </div>
        <BoxStage />
      </section>

      <button class="deck-toggle" @click="showDeck = !showDeck">
        {{ showDeck ? '收起设置' : '展开设置' }}
      </button>
      <ControlDeck v-if="showDeck" class="deck" />
    </main>

    <main v-else class="print-area">
      <PrintSheet />
    </main>

    <div v-if="state.toast" class="toast" :class="state.toast.tone">
      {{ state.toast.text }}
    </div>

    <footer class="statusbar">
      <span>周长 {{ layout.displayCircumference.value.toFixed(0) }} mm</span>
      <span class="sep">·</span>
      <span>纸圈 {{ layout.displayRings.value.length }} 条</span>
      <span class="sep">·</span>
      <span>转动 {{ state.rotation.toFixed(0) }}°</span>
      <span class="sep">·</span>
      <span>{{ state.back ? '背面' : '正面' }}</span>
      <span v-if="selectedText" class="sel">
        选中：{{ selectedText.ring.name }} / {{ itemLabel(selectedText.item) }}
      </span>
      <span class="keys muted">← → 转动 · B 翻面</span>
    </footer>
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 640px;
  overflow: hidden;
}

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 18px;
  background: linear-gradient(180deg, #f8f4ea 0%, #f1ebdd 100%);
  border-bottom: 1px solid #d5cbb5;
  flex-wrap: wrap;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.logo {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 2px solid var(--ink);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: -0.04em;
  background: radial-gradient(circle at 35% 30%, #fffdf7 0%, #efe6d2 70%);
}

h1 {
  margin: 0;
  font-size: 16px;
  letter-spacing: 0.02em;
}

.tiny {
  font-size: 11px;
  margin: 1px 0 0;
}

.tabs {
  display: inline-flex;
  background: #ece5d5;
  border: 1px solid #d5cbb5;
  border-radius: 8px;
  padding: 2px;
  gap: 2px;
}

.tab {
  border: 0;
  background: transparent;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 6px;
  color: var(--ink-soft);
}

.tab.on {
  background: #fffdf7;
  color: var(--ink);
  box-shadow: 0 1px 2px rgba(40, 32, 18, 0.12);
  font-weight: 600;
}

.sample-switch {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.field-label.tight {
  margin-bottom: 0;
}

.sample-switch select {
  height: 30px;
  border: 1px solid #cec3ad;
  border-radius: 6px;
  background: #fffdf7;
  padding: 0 8px;
  font-size: 12px;
  min-width: 150px;
}

.studio {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.workspace {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
}

.paper-side {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  background: #f6f1e5;
}

.paper-side > :deep(.flat-paper) {
  flex: 1;
  min-height: 0;
}

.sample-note {
  margin: 0;
  padding: 6px 16px 10px;
  font-size: 11.5px;
  color: #5b5342;
  border-top: 1px dashed #ddd3bd;
  line-height: 1.5;
}

.sample-note strong {
  color: var(--ink);
}

.inline-check {
  margin-left: 8px;
  border: 1px solid #c9bda3;
  background: #fffdf7;
  border-radius: 6px;
  padding: 2px 8px;
  font-size: 10.5px;
  color: #2a5aa5;
}

.inline-check:hover {
  border-color: #2a5aa5;
}

.deck-toggle {
  align-self: flex-end;
  margin: 0 16px;
  transform: translateY(1px);
  border: 1px solid #d5cbb5;
  border-bottom: 0;
  background: #f8f4e9;
  border-radius: 7px 7px 0 0;
  font-size: 11px;
  padding: 3px 10px;
  color: var(--ink-soft);
  z-index: 2;
}

.deck {
  height: 306px;
  flex: 0 0 auto;
  overflow: hidden;
  min-height: 214px;
}

.deck :deep(.deck-scroll) {
  height: 100%;
}

.print-area {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.toast {
  position: fixed;
  right: 20px;
  bottom: 46px;
  background: rgba(23, 32, 43, 0.92);
  color: #fbf8f1;
  font-size: 12px;
  padding: 8px 14px;
  border-radius: 8px;
  box-shadow: 0 8px 20px rgba(20, 16, 8, 0.22);
  z-index: 10;
  animation: toast-in 0.18s ease-out;
}

.toast.warn {
  background: #7c3a08;
}

@keyframes toast-in {
  from {
    transform: translateY(6px);
    opacity: 0;
  }
  to {
    transform: translateY(0);
    opacity: 1;
  }
}

.statusbar {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--ink-soft);
  padding: 5px 16px;
  border-top: 1px solid #d5cbb5;
  background: #efe9dc;
  flex-wrap: wrap;
}

.sep {
  opacity: 0.4;
}

.sel {
  margin-left: 12px;
  color: var(--accent);
}

.keys {
  margin-left: auto;
}

@media (max-height: 880px) {
  .deck {
    height: 204px;
  }

  .topbar {
    padding: 6px 16px;
  }

  .box-controls :deep(.hint) {
    display: none;
  }

  .box-controls :deep(.box-controls) {
    gap: 6px;
    padding: 6px 16px 8px;
  }
}

@media (max-height: 760px) {
  .deck {
    height: 214px;
  }
}

@media (max-width: 960px) {
  .workspace {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
  }
}
</style>

<script setup lang="ts">
import { ref } from 'vue'
import {
  applyExample,
  committed,
  committedErrors,
  draft,
  exportJson,
  importJson,
  loadPreset,
  undo,
  undoStack,
  type ExampleKind,
} from './store'
import { presets } from './theme/presets'
import TokenEditor from './components/TokenEditor.vue'
import PreviewPane from './components/PreviewPane.vue'
import InspectorPanel from './components/InspectorPanel.vue'
import ImpactPanel from './components/ImpactPanel.vue'

const fileInput = ref<HTMLInputElement | null>(null)
const importError = ref('')

function onExport(): void {
  const blob = new Blob([exportJson()], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${committed.value.id}.theme.json`
  a.click()
  URL.revokeObjectURL(a.href)
}

function onImportFile(e: Event): void {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file) return
  file.text().then((text) => {
    importError.value = importJson(text) ?? ''
  })
  ;(e.target as HTMLInputElement).value = ''
}

const examples: { kind: ExampleKind; label: string; title: string }[] = [
  { kind: 'contrast', label: '示例：按钮改坏对比度', title: '把按钮背景改成浅灰，按钮文字立刻不达标' },
  { kind: 'darkOnly', label: '示例：仅暗色覆盖', title: '只在暗色覆盖选中底色，普通模式不受影响' },
  { kind: 'cycle', label: '示例：引用成环', title: '正文 ↔ 链接互相引用，观察受影响用途与过期颜色' },
]
</script>

<template>
  <header class="top">
    <strong class="title">主题试色台</strong>
    <label class="field">
      主题
      <select :value="committed.id" @change="loadPreset(($event.target as HTMLSelectElement).value)">
        <option v-for="p in presets" :key="p.id" :value="p.id">{{ p.name }}</option>
        <option v-if="!presets.some((p) => p.id === committed.id)" :value="committed.id">
          {{ committed.name }}
        </option>
      </select>
    </label>
    <button :disabled="!undoStack.length" @click="undo">撤销（{{ undoStack.length }}）</button>
    <span class="sep" />
    <button
      v-for="ex in examples"
      :key="ex.kind"
      class="example"
      :title="ex.title"
      @click="applyExample(ex.kind)"
    >
      {{ ex.label }}
    </button>
    <span class="sep" />
    <button @click="onExport">导出主题</button>
    <button @click="fileInput?.click()">导入主题</button>
    <input ref="fileInput" type="file" accept=".json,application/json" hidden @change="onImportFile" />
    <span v-if="importError" class="import-err">{{ importError }}</span>
    <span v-if="draft" class="draft-flag">有未确认的修改</span>
  </header>

  <div v-if="committedErrors.light.length || committedErrors.dark.length" class="global-errors">
    <template v-for="mode in ['light', 'dark'] as const" :key="mode">
      <span v-for="e in committedErrors[mode]" :key="mode + e.token" class="err-item">
        [{{ mode === 'light' ? '普通' : '暗色' }}] {{ e.token }}：{{ e.message }}
      </span>
    </template>
  </div>

  <main class="layout">
    <aside class="col editor">
      <TokenEditor />
    </aside>
    <section class="col preview">
      <ImpactPanel />
      <PreviewPane />
    </section>
    <aside class="col inspector">
      <InspectorPanel />
    </aside>
  </main>
</template>

<style>
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  font-family: -apple-system, 'PingFang SC', 'Helvetica Neue', sans-serif;
  background: #eef0f4;
  color: #222;
}
#app {
  height: 100vh;
  display: flex;
  flex-direction: column;
}

header.top {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  background: #fff;
  border-bottom: 1px solid #ddd;
  flex-wrap: wrap;
}
header.top .title {
  font-size: 15px;
  margin-right: 6px;
}
header.top .field {
  font-size: 12px;
  color: #666;
  display: flex;
  align-items: center;
  gap: 4px;
}
header.top button,
header.top select {
  font-size: 12px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid #ccc;
  background: #fff;
  cursor: pointer;
}
header.top button:disabled {
  opacity: 0.45;
  cursor: default;
}
header.top button.example {
  border-color: #c9a44a;
  color: #8a6a10;
  background: #fffaf0;
}
.sep {
  width: 1px;
  height: 18px;
  background: #ddd;
}
.import-err {
  color: #b02020;
  font-size: 12px;
}
.draft-flag {
  font-size: 12px;
  color: #8a6a10;
  background: #fff3cf;
  border-radius: 99px;
  padding: 2px 10px;
}

.global-errors {
  background: #fdecec;
  border-bottom: 1px solid #e5a3a3;
  color: #a02020;
  font-size: 12px;
  padding: 6px 14px;
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
  font-family: ui-monospace, monospace;
}

main.layout {
  flex: 1;
  display: grid;
  grid-template-columns: 380px minmax(0, 1fr) 400px;
  min-height: 0;
}
.col {
  overflow: auto;
  padding: 12px;
}
.col.editor {
  background: #fafbfc;
  border-right: 1px solid #e2e4e8;
}
.col.inspector {
  background: #fafbfc;
  border-left: 1px solid #e2e4e8;
}

/* ---- 预览片段节点：颜色全部来自 CSS 变量，由渲染器按主题注入 ---- */
.n {
  position: relative;
}
.n.has-bg {
  background: var(--bg);
}
.n.has-fg {
  color: var(--fg);
}
.n.has-bd {
  border: 1px solid var(--bd);
}
.n.hov-bg:hover {
  background: var(--bg-h);
}
.n.hov-fg:hover {
  color: var(--fg-h);
}
.n.sel.sel-bg {
  background: var(--bg-sel);
}
.n.sel.sel-fg {
  color: var(--fg-sel);
}
.n.selectable {
  cursor: pointer;
}
.n.stale {
  outline: 2px dashed #d33;
  outline-offset: 1px;
}
.stale-tag {
  position: absolute;
  top: 2px;
  right: 4px;
  font-size: 10px;
  color: #fff;
  background: #d33;
  border-radius: 3px;
  padding: 0 4px;
  pointer-events: none;
}

.page {
  padding: 16px;
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-items: stretch;
  box-shadow: 0 1px 3px rgba(20, 20, 40, 0.12);
}
.btn {
  align-self: flex-start;
  padding: 7px 16px;
  border-radius: 7px;
  font-size: 13px;
  cursor: pointer;
  user-select: none;
}
.btn.ghost {
  background: transparent;
}
.linklike {
  align-self: flex-start;
  font-size: 13px;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.card {
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.card-title {
  font-weight: 600;
  font-size: 14px;
  padding: 2px 6px;
}
.row {
  padding: 8px 6px;
  border-radius: 7px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.row-title {
  font-size: 13px;
}
.row-sub {
  font-size: 12px;
}
.chip {
  align-self: flex-start;
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 99px;
  margin: 4px 6px;
}
.field-label {
  font-size: 12px;
}
.input {
  padding: 7px 10px;
  border-radius: 7px;
  font-size: 13px;
}
.helper {
  font-size: 12px;
}
.banner {
  padding: 8px 10px;
  border-radius: 7px;
  font-size: 13px;
}
</style>

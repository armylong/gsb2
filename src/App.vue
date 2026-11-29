<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { SAMPLE_DOCS, VARIANT_LABEL, findDoc } from '@/data/docs'
import type { EditableField, ReadingRules, ThemeKey, WindowMeasurement } from '@/engine/types'
import { SCENARIOS } from '@/state/scenarios'
import { createWorkspace } from '@/state/workspace'
import { locateBlock, type WindowContext } from '@/state/locate'
import { configLabel, useWindowFindings } from '@/composables/useWindowFindings'
import { buildReport, fallbackMeasurement } from '@/engine/report'
import { checklistFileName, renderChecklistHtml } from '@/engine/checklist'
import { MAIL_CSS } from '@/styles/mailStyles'
import type { SampleImageKey } from '@/data/images'
import { themeFor } from '@/engine/themes'
import { FALLBACK_LABEL, blockLabel } from '@/engine/labels'
import PreviewWindow from '@/components/PreviewWindow.vue'
import MailCanvas from '@/components/MailCanvas.vue'
import RulesPanel from '@/components/RulesPanel.vue'
import BlockEditor from '@/components/BlockEditor.vue'
import ChecklistDialog from '@/components/ChecklistDialog.vue'

const workspace = createWorkspace()

const doc = computed(() => findDoc(workspace.docId.value) ?? SAMPLE_DOCS[0]!)
const plans = workspace.plans
const cfgA = computed(() => workspace.windows.value.A)
const cfgB = computed(() => workspace.windows.value.B)

const findingsA = useWindowFindings(
  () => cfgA.value,
  () => plans.value.A,
  () => workspace.measurementFor('A'),
)
const findingsB = useWindowFindings(
  () => cfgB.value,
  () => plans.value.B,
  () => workspace.measurementFor('B'),
)

const contexts = computed<Record<'A' | 'B', WindowContext>>(() => ({
  A: {
    windowId: 'A',
    label: configLabel(cfgA.value),
    sourceLabel: cfgA.value.source === 'original' ? '原稿' : '修改稿',
    env: cfgA.value.env,
    plan: plans.value.A,
    measurement: workspace.measurementFor('A'),
  },
  B: {
    windowId: 'B',
    label: configLabel(cfgB.value),
    sourceLabel: cfgB.value.source === 'original' ? '原稿' : '修改稿',
    env: cfgB.value.env,
    plan: plans.value.B,
    measurement: workspace.measurementFor('B'),
  },
}))

const location = computed(() => {
  const id = workspace.selectedBlockId.value
  if (!id) return null
  return locateBlock(workspace.draft.value, id, contexts.value.A, contexts.value.B)
})

function issueSet(id: 'A' | 'B') {
  return id === 'A' ? findingsA.value : findingsB.value
}

/** 本窗口哪些版块用到了后备内容, 供窗口卡片折叠列表使用。 */
function fallbackSummary(id: 'A' | 'B') {
  return plans.value[id].blocks
    .filter((item) => item.fallbacks.length > 0)
    .map((item) => ({
      blockId: item.block.id,
      label: `${item.block.id} · ${blockLabel(item.block)}`,
      kinds: [...new Set(item.fallbacks.map((fallback) => FALLBACK_LABEL[fallback.kind]))],
    }))
}

function onMeasure(id: 'A' | 'B', measurement: WindowMeasurement) {
  workspace.storeMeasurement(id, measurement)
}

function onSelect(blockId: string) {
  workspace.selectBlock(blockId)
}

function onEditField(blockId: string, field: EditableField, value: string) {
  workspace.editField(blockId, field, value)
}

function onSetImage(blockId: string, key: SampleImageKey | null) {
  workspace.setBlockImage(blockId, key)
}

// ---- 场景抽屉 ----
const scenarioOpen = ref(false)
const activeScenario = ref<string | null>(null)

function applyScenario(key: string) {
  workspace.applyScenario(key)
  activeScenario.value = key
  scenarioOpen.value = false
}

// ---- 核对单 ----
const checklistOpen = ref(false)
const exporting = ref(false)
const exportError = ref<string | null>(null)

function measurementOrFallback(id: 'A' | 'B') {
  return workspace.measurementFor(id) ?? fallbackMeasurement(plans.value[id])
}

const report = computed(() =>
  buildReport({
    title: `邮件阅读环境核对单 · ${doc.value.id}`,
    modeLabel: '双窗对照',
    revision: workspace.revision.value,
    doc: workspace.draft.value,
    windows: [
      {
        windowId: 'A',
        sourceLabel: cfgA.value.source === 'original' ? '原稿' : '修改稿',
        plan: plans.value.A,
        measurement: measurementOrFallback('A'),
        hiddenBlockIds: workspace.hiddenBlockIds.value,
      },
      {
        windowId: 'B',
        sourceLabel: cfgB.value.source === 'original' ? '原稿' : '修改稿',
        plan: plans.value.B,
        measurement: measurementOrFallback('B'),
        hiddenBlockIds: workspace.hiddenBlockIds.value,
      },
    ],
  }),
)

const exportedHtml = ref<string | null>(null)

async function buildHtml(): Promise<string> {
  return renderChecklistHtml(report.value, { mailCss: MAIL_CSS })
}

async function openChecklist() {
  checklistOpen.value = true
  exportError.value = null
  try {
    exportedHtml.value = await buildHtml()
  } catch (error) {
    exportError.value = error instanceof Error ? error.message : String(error)
  }
}

async function downloadChecklist() {
  exporting.value = true
  exportError.value = null
  try {
    const html = exportedHtml.value ?? (await buildHtml())
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = checklistFileName(report.value)
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  } catch (error) {
    exportError.value = error instanceof Error ? error.message : String(error)
  } finally {
    exporting.value = false
  }
}

function printChecklist() {
  // 打印的是导出文件本身, 不是当前页面; 若尚未生成则先生成。
  const html = exportedHtml.value
  if (!html) {
    void buildHtml().then((value) => {
      exportedHtml.value = value
      printChecklist()
    })
    return
  }
  const frame = document.createElement('iframe')
  frame.style.position = 'fixed'
  frame.style.right = '0'
  frame.style.bottom = '0'
  frame.style.width = '0'
  frame.style.height = '0'
  frame.style.border = '0'
  document.body.appendChild(frame)
  const win = frame.contentWindow
  if (!win) return
  win.document.open()
  win.document.write(html)
  win.document.close()
  setTimeout(() => {
    win.focus()
    win.print()
    setTimeout(() => frame.remove(), 1000)
  }, 300)
}

// ---- 键盘 ----
function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  const typing =
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !typing) {
    event.preventDefault()
    workspace.undo()
  }
  if (event.key === 'Escape') {
    if (checklistOpen.value) checklistOpen.value = false
    else if (scenarioOpen.value) scenarioOpen.value = false
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

// ---- 窗口控件 ----
function setRule(id: 'A' | 'B', key: keyof ReadingRules, value: ReadingRules[keyof ReadingRules]) {
  workspace.setRule(id, key, value as never)
}

function setTheme(id: 'A' | 'B', theme: ThemeKey) {
  workspace.setWindowTheme(id, theme)
}

const ruleCopyState = reactive({
  from: 'A' as 'A' | 'B',
  to: 'B' as 'A' | 'B',
})

const docOptions = computed(() =>
  SAMPLE_DOCS.map((item) => ({ id: item.id, label: VARIANT_LABEL[item.variant], doc: item })),
)
</script>

<template>
  <div class="app-shell">
    <header class="app-head">
      <div class="brand">
        <h1>邮件阅读环境校样台</h1>
        <p>用程序自带的安全假片段, 在两个独立的简化阅读窗口里核对折行、溢出的落位。</p>
      </div>
      <div class="head-controls">
        <label class="select-field">
          <span>版型</span>
          <select
            :value="workspace.docId.value"
            data-control="doc-select"
            @change="workspace.selectDoc(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="option in docOptions" :key="option.id" :value="option.id">
              {{ option.label }} · {{ option.id }}
            </option>
          </select>
        </label>
        <button type="button" class="btn" data-action="open-scenarios" @click="scenarioOpen = true">
          校样场景
        </button>
        <button type="button" class="btn btn-primary" data-action="open-checklist" @click="openChecklist">
          生成核对单
        </button>
      </div>
    </header>

    <section class="workbench">
      <div class="windows-column">
        <PreviewWindow
          v-for="id in (['A', 'B'] as const)"
          :key="id"
          :id="id"
          :config="id === 'A' ? cfgA : cfgB"
          :env="(id === 'A' ? cfgA : cfgB).env"
          :plan-signature="plans[id].signature"
          :measurement-source="workspace.measurementFor(id)?.source ?? null"
          :findings="issueSet(id).findings"
          :hidden-count="plans[id].blocks.filter((b) => !b.visible).length"
          :visible-count="plans[id].blocks.filter((b) => b.visible).length"
          :column-overflow-px="issueSet(id).columnOverflowPx"
          :fallback-summary="fallbackSummary(id)"
          @update:width="workspace.setWindowWidth(id, $event)"
          @update:font="workspace.setWindowFont(id, $event)"
          @update:source="workspace.setWindowSource(id, $event)"
          @select-block="onSelect"
        >
          <MailCanvas
            v-if="id === 'A'"
            :plan="plans.A"
            :theme="themeFor(cfgA.env.theme)"
            :selected-block-id="workspace.selectedBlockId.value"
            :focus-tick="workspace.focusTick.value"
            :hidden-block-ids="[...workspace.hiddenBlockIds.value]"
            :column-overflow-px="issueSet('A').columnOverflowPx"
            window-id="A"
            @select="onSelect"
            @measure="onMeasure('A', $event)"
          />
          <MailCanvas
            v-else
            :plan="plans.B"
            :theme="themeFor(cfgB.env.theme)"
            :selected-block-id="workspace.selectedBlockId.value"
            :focus-tick="workspace.focusTick.value"
            :hidden-block-ids="[...workspace.hiddenBlockIds.value]"
            :column-overflow-px="issueSet('B').columnOverflowPx"
            window-id="B"
            @select="onSelect"
            @measure="onMeasure('B', $event)"
          />
        </PreviewWindow>
      </div>

      <aside class="side-column">
        <BlockEditor
          :doc="workspace.draft.value"
          :selected-block-id="workspace.selectedBlockId.value"
          :location="location"
          :hidden-block-ids="[...workspace.hiddenBlockIds.value]"
          :can-undo="workspace.canUndo.value"
          :undo-label="workspace.undoLabel.value"
          :has-draft-changes="workspace.hasDraftChanges.value"
          @select="onSelect"
          @edit-field="onEditField"
          @set-image="onSetImage"
          @toggle-hidden="workspace.toggleBlockHidden"
          @undo="workspace.undo"
          @reset="workspace.resetDraft"
        />

        <RulesPanel
          id="A"
          :config="cfgA"
          @set-rule="(key: keyof ReadingRules, value: ReadingRules[keyof ReadingRules]) => setRule('A', key, value)"
          @set-theme="(theme: string) => setTheme('A', theme as ThemeKey)"
        />
        <RulesPanel
          id="B"
          :config="cfgB"
          @set-rule="(key: keyof ReadingRules, value: ReadingRules[keyof ReadingRules]) => setRule('B', key, value)"
          @set-theme="(theme: string) => setTheme('B', theme as ThemeKey)"
        />

        <div class="rules-copy">
          <span>把</span>
          <select v-model="ruleCopyState.from" aria-label="规则来源窗口">
            <option value="A">A 窗</option>
            <option value="B">B 窗</option>
          </select>
          <span>的规则复制到</span>
          <select v-model="ruleCopyState.to" aria-label="规则目标窗口">
            <option value="A">A 窗</option>
            <option value="B">B 窗</option>
          </select>
          <button
            type="button"
            class="btn"
            :disabled="ruleCopyState.from === ruleCopyState.to"
            data-action="copy-rules"
            @click="workspace.copyRules(ruleCopyState.from, ruleCopyState.to)"
          >应用</button>
        </div>
      </aside>
    </section>

    <footer class="app-foot">
      <span>假片段与样图均为内置数据, 不发外部请求。</span>
      <span v-if="workspace.hasDraftChanges.value">修改稿有未提交的改动 (r{{ workspace.revision.value }})</span>
      <span v-else>修改稿与原稿一致</span>
    </footer>

    <div v-if="scenarioOpen" class="drawer-overlay" @click.self="scenarioOpen = false">
      <div class="drawer" role="dialog" aria-modal="true" aria-label="校样场景">
        <header class="drawer-head">
          <h2>校样场景</h2>
          <button type="button" class="btn" data-action="close-scenarios" @click="scenarioOpen = false">关闭</button>
        </header>
        <p class="drawer-hint">每个场景把两个窗口的完整条件一次写好, 用来快速复现需求里点名的几类问题。</p>
        <p class="drawer-hint drawer-hint-strong">切场景会重置修改稿与遮罩, 但不会改动原稿样例。</p>
        <ul class="scenario-list">
          <li v-for="scenario in SCENARIOS" :key="scenario.key">
            <button
              type="button"
              class="scenario-btn"
              :class="{ active: activeScenario === scenario.key }"
              :data-scenario="scenario.key"
              @click="applyScenario(scenario.key)"
            >
              <span class="scenario-title">{{ scenario.title }}</span>
              <span class="scenario-intent">{{ scenario.intent }}</span>
              <span class="scenario-meta">
                {{ scenario.docId }} · A {{ scenario.windows.A.bodyWidthPx }}px ·
                B {{ scenario.windows.B.bodyWidthPx }}px
              </span>
            </button>
          </li>
        </ul>
      </div>
    </div>

    <ChecklistDialog
      :report="report"
      :open="checklistOpen"
      @close="checklistOpen = false"
      @download="downloadChecklist"
      @print="printChecklist"
    />

    <p v-if="exportError" class="export-error">导出失败: {{ exportError }}</p>
    <p v-if="exporting" class="export-busy">正在准备下载…</p>
  </div>
</template>

<style scoped>
.app-shell {
  max-width: 1560px;
  margin: 0 auto;
  padding: 18px 20px 48px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.app-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.brand h1 {
  margin: 0;
  font-size: 19px;
  letter-spacing: 0.01em;
}

.brand p {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--proof-text-muted);
  max-width: 62ch;
}

.head-controls {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}

.select-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
  color: var(--proof-text-muted);
}

.select-field select {
  padding: 5px 8px;
  border: 1px solid var(--proof-border);
  border-radius: 8px;
  font-size: 12px;
  background: var(--proof-surface);
}

.btn {
  border: 1px solid var(--proof-border-strong);
  background: var(--proof-surface);
  border-radius: 8px;
  padding: 5px 12px;
  font-size: 12px;
}

.btn-primary {
  background: var(--proof-accent);
  border-color: var(--proof-accent);
  color: #fff;
}

.workbench {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 372px;
  gap: 14px;
  align-items: start;
}

@media (max-width: 1160px) {
  .workbench {
    grid-template-columns: minmax(0, 1fr);
  }
}

.windows-column {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}

@media (max-width: 900px) {
  .windows-column {
    grid-template-columns: minmax(0, 1fr);
  }
}

.side-column {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.rules-copy {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--proof-text-muted);
  padding: 10px 12px;
  border: 1px dashed var(--proof-border-strong);
  border-radius: var(--proof-radius);
}

.rules-copy select {
  padding: 3px 6px;
  border: 1px solid var(--proof-border);
  border-radius: 6px;
  background: var(--proof-surface);
  font-size: 11.5px;
}

.app-foot {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  font-size: 11px;
  color: var(--proof-text-muted);
  border-top: 1px solid var(--proof-border);
  padding-top: 10px;
}

.drawer-overlay {
  position: fixed;
  inset: 0;
  background: rgba(18, 22, 28, 0.4);
  z-index: 50;
  display: flex;
  justify-content: flex-end;
}

.drawer {
  width: min(460px, 100%);
  height: 100%;
  background: var(--proof-surface);
  padding: 18px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-shadow: -12px 0 40px rgba(10, 14, 20, 0.2);
}

.drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.drawer-head h2 {
  margin: 0;
  font-size: 16px;
}

.drawer-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--proof-text-muted);
}

.drawer-hint-strong {
  color: var(--proof-issue);
}

.scenario-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scenario-btn {
  width: 100%;
  text-align: left;
  border: 1px solid var(--proof-border);
  border-radius: 10px;
  background: var(--proof-surface-2);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.scenario-btn:hover {
  border-color: var(--proof-accent);
}

.scenario-btn.active {
  border-color: var(--proof-accent);
  background: var(--proof-accent-soft);
}

.scenario-title {
  font-size: 13px;
  font-weight: 700;
}

.scenario-intent {
  font-size: 11.5px;
  color: var(--proof-text-muted);
  line-height: 1.5;
}

.scenario-meta {
  font-size: 10.5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: var(--proof-text-muted);
}

.export-error {
  margin: 0;
  font-size: 12px;
  color: var(--proof-issue);
}

.export-busy {
  margin: 0;
  font-size: 12px;
  color: var(--proof-accent);
}
</style>

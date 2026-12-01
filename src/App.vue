<template>
  <div class="app-shell">
    <aside class="sidebar">
      <header class="brand">
        <div class="brand-mark">术</div>
        <div>
          <h1>术语一致性审校台</h1>
          <p>假帮助文本 · {{ corpusVersion }}</p>
        </div>
      </header>

      <nav class="toc">
        <button
          v-for="section in sections"
          :key="section.id"
          :class="['toc-item', { active: activeSectionId === section.id }]"
          @click="gotoSection(section.id)"
        >
          <span class="toc-type">{{ SECTION_LABELS[section.type] }}</span>
          <span class="toc-title">{{ section.title }}</span>
          <span class="toc-count">{{ sectionHitCount(section.id) }}</span>
        </button>
      </nav>

      <div class="legend">
        <span v-for="kind in legendKinds" :key="kind" :class="['chip', kind]">
          {{ KIND_LABELS[kind] }}
          <b>{{ summary[kind] }}</b>
        </span>
      </div>

      <div class="pending-stats">
        <div><span>未处理命中</span><b>{{ undecidedHits.length }}</b></div>
        <div><span>待应用决定</span><b>{{ pendingDecisions.length }}</b></div>
        <div><span>冲突待定位</span><b class="warn-text">{{ plan.conflicts.length }}</b></div>
      </div>

      <footer class="save-state">
        <span v-if="saveError" class="save-error">⚠ {{ saveError }}</span>
        <span v-else-if="lastSavedAt">草稿已保存 {{ formatTime(lastSavedAt) }}</span>
        <span v-else>暂无改动，改动会自动保存</span>
      </footer>
    </aside>

    <main class="main">
      <header class="toolbar">
        <div class="toolbar-title">
          <h2>{{ activeSection ? activeSection.title : '全部章节' }}</h2>
          <span class="muted">
            {{ filters.sectionTypes.length ? '按类型筛选' : '全文' }} · 未决定
            {{ undecidedHits.length }} · 待应用 {{ pendingDecisions.length }}
          </span>
        </div>

        <div class="toolbar-filters">
          <label class="field">
            <span>章节类型</span>
            <select :value="sectionFilterValue" @change="onSectionFilterChange">
              <option value="all">全部</option>
              <option v-for="type in SECTION_TYPES" :key="type" :value="type">
                {{ SECTION_LABELS[type] }}
              </option>
            </select>
          </label>
          <label class="field">
            <span>语言</span>
            <select v-model="filters.language">
              <option value="all">全部</option>
              <option value="zh">中文</option>
              <option value="en">英文</option>
            </select>
          </label>
          <label class="field">
            <span>分类</span>
            <select :value="kindFilterValue" @change="onKindFilterChange">
              <option value="all">全部</option>
              <option v-for="kind in legendKinds" :key="kind" :value="kind">
                {{ KIND_LABELS[kind] }}
              </option>
            </select>
          </label>
          <label class="field search">
            <span>搜索</span>
            <input v-model="filters.query" placeholder="词、规则、段落…" />
          </label>
          <label class="checkbox">
            <input v-model="filters.onlyUndecided" type="checkbox" />
            <span>只看待处理</span>
          </label>
          <label class="checkbox">
            <input v-model="filters.showNested" type="checkbox" />
            <span>显示内嵌命中</span>
          </label>
        </div>

        <div class="toolbar-actions">
          <button class="ghost" @click="resetFilters()">重置筛选</button>
          <button class="ghost danger" @click="confirmReset">清空草稿</button>
        </div>
      </header>

      <div class="workbench">
        <section class="doc-pane">
          <div v-if="loadMessage" class="banner warn">{{ loadMessage }}</div>
          <div v-if="restoredSummary" class="banner info">{{ restoredSummary }}</div>

          <section
            v-for="section in visibleSections"
            :id="`section-${section.id}`"
            :key="section.id"
            class="doc-section"
            :class="{ 'section-active': activeSectionId === section.id && !filters.sectionTypes.length }"
          >
            <header class="doc-section-head">
              <span class="tag" :class="section.type">{{ SECTION_LABELS[section.type] }}</span>
              <h3>{{ section.title }}</h3>
              <button
                v-if="hasParagraphEdits(section)"
                class="link small"
                @click="resetSectionParagraphs(section)"
              >恢复本节原文</button>
            </header>

            <article
              v-for="paragraph in section.paragraphs"
              :key="paragraph.id"
              class="paragraph-card"
              :class="{ focused: focusedParagraphId === paragraph.id }"
            >
              <header class="paragraph-head">
                <span class="paragraph-title">{{ paragraph.title }}</span>
                <span class="muted">{{ paragraph.lang === 'zh' ? '中文' : '英文' }}</span>
                <span class="muted">{{ (analysis.byParagraph[paragraph.id] ?? []).length }} 处命中</span>
                <button class="link" @click.stop="toggleEditing(paragraph.id)">
                  {{ editingParagraphId === paragraph.id ? '完成编辑' : '手动编辑' }}
                </button>
                <button
                  v-if="texts[paragraph.id] !== baseText(paragraph.id)"
                  class="link"
                  @click.stop="resetParagraph(paragraph.id)"
                >
                  恢复原文
                </button>
              </header>

              <textarea
                v-if="editingParagraphId === paragraph.id"
                class="paragraph-editor"
                :value="texts[paragraph.id]"
                rows="4"
                @input="onParagraphEdit(paragraph.id, $event)"
              ></textarea>

              <div v-else class="paragraph-body" @click="focusParagraph(paragraph.id)">
                <template
                  v-for="(segment, index) in paragraphSegments(paragraph.id, texts[paragraph.id])"
                  :key="index"
                >
                  <span v-if="!segment.hit">{{ segment.text }}</span>
                  <button
                    v-else
                    class="hit-token"
                    :class="[segment.hit.kind, { selected: selectedKey === segment.hit.key }]"
                    :title="tokenTitle(segment.hit)"
                    @click.stop="onTokenClick(segment.hit, paragraph.id)"
                  >
                    {{ segment.text }}<sup v-if="nestedCount(segment.hit) > 0" class="nested-badge">↳{{ nestedCount(segment.hit) }}</sup>
                  </button>
                </template>
              </div>

              <footer class="paragraph-foot">
                <button
                  v-for="hit in paragraphHits(paragraph.id)"
                  :key="hit.key"
                  class="foot-chip"
                  :class="[hit.kind, { selected: selectedKey === hit.key, decided: decisionByKey.has(hit.key) }]"
                  @click="onTokenClick(hit, paragraph.id)"
                >
                  #{{ hit.ordinal }} {{ hit.ruleLabel }} · {{ KIND_LABELS[hit.kind] }}
                  <span v-if="decisionByKey.has(hit.key)" class="decided-dot">●</span>
                  <span v-if="hit.repeat" class="repeat-badge">
                    {{ hit.repeat.role === 'origin' ? '首现' : '重复' }}
                  </span>
                </button>
              </footer>
            </article>
          </section>
        </section>

        <aside class="detail-pane">
          <HitDetail
            v-if="selectedHit"
            :hit="selectedHit"
            :decision="selectedDecision ?? null"
            :paragraph-text="texts[selectedHit.paragraphId]"
            :paragraph-title="paragraphTitle(selectedHit.paragraphId)"
            :trace="analysis.paragraphTrace[selectedHit.paragraphId] ?? []"
            :nested-hits="nestedHitsFor(selectedHit)"
            :on-select="onSelectHit"
            @close="selectKey(null)"
            @decide="onDecide"
            @remove="removeDecision"
            @simulate-edit="simulateNearbyEdit"
          />
          <div v-else class="empty-detail">
            <h3>选择一处命中</h3>
            <p>点击正文中的彩色词，查看它命中的规则、判定次序、括号/内嵌/重复信息，并确认保留或选择替代写法。</p>
            <p class="muted">键盘 ↑ ↓ 可在命中之间移动，Esc 取消选择。</p>
          </div>
        </aside>
      </div>

      <GlossaryPanel />

      <section class="bottom-panels">
        <div class="pane-stack">
        <ApplyPanel
          :plan="plan"
          :paragraph-title="paragraphTitle"
          :undo-count="undo.length"
          :last-diffs="lastDiffs"
          @apply="applyPlan()"
          @relocate="relocateConflict"
          @undo="undoLastBatch()"
          @remove-decision="removeDecisionById"
          @export-json="onExportJson"
          @export-csv="onExportCsv"
        />
        <DecisionList
          :decisions="decisions"
          :focus-paragraph="focusParagraph"
          @remove="removeDecisionById"
        />
        </div>
        <div class="side-stack">
          <SelfCheckPanel />
        </div>
      </section>
    </main>

    <ToastHost :message="notice" @dismiss="setNotice(null)" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ApplyPanel from './components/ApplyPanel.vue'
import HitDetail from './components/HitDetail.vue'
import SelfCheckPanel from './components/SelfCheckPanel.vue'
import DecisionList from './components/DecisionList.vue'
import GlossaryPanel from './components/GlossaryPanel.vue'
import ToastHost from './components/ToastHost.vue'
import { CORPUS } from './core/fixtures'
import type { DecisionAction, Hit, HitKind, SectionType } from './core/types'
import { exportDecisionsCsv } from './core/export'
import { KIND_LABELS, SECTION_LABELS, SECTION_TYPES } from './labels'
import {
  analysis,
  applyPlan,
  baseText,
  corpusVersion,
  decisionByKey,
  decide,
  exportPayload,
  filters,
  lastBatchDiff,
  lastSavedAt,
  loadMessage,
  notice,
  paragraphHits,
  paragraphSegments,
  paragraphTitle,
  plan,
  relocateConflict,
  removeDecision,
  removeDecisionById,
  resetAll,
  resetFilters,
  resetParagraph,
  saveError,
  sections,
  selectHit,
  selectKey,
  selectRelative,
  selectedDecision,
  selectedHit,
  selectedKey,
  setNotice,
  simulateNearbyEdit,
  summary,
  texts,
  undo,
  undoLastBatch,
  updateParagraphText,
  decisions,
  undecidedHits,
  pendingDecisions,
  restoredSummary,
} from './state/store'

const legendKinds = ['preferred', 'allowed', 'replace', 'parenthetical', 'nested'] as const

const sectionFilterValue = computed(() =>
  filters.sectionTypes.length === 1 ? filters.sectionTypes[0] : 'all',
)
const kindFilterValue = computed(() => (filters.kinds.length === 1 ? filters.kinds[0] : 'all'))

function onSectionFilterChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  filters.sectionTypes = value === 'all' ? [] : [value as SectionType]
}

function onKindFilterChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  filters.kinds = value === 'all' ? [] : [value as HitKind]
}

const lastDiffs = computed(() => lastBatchDiff())

const editingParagraphId = ref<string | null>(null)

function toggleEditing(paragraphId: string) {
  editingParagraphId.value = editingParagraphId.value === paragraphId ? null : paragraphId
}

function onParagraphEdit(paragraphId: string, event: Event) {
  const value = (event.target as HTMLTextAreaElement).value
  updateParagraphText(paragraphId, value)
}

const activeSectionId = ref(CORPUS.sections[0].id)
const focusedParagraphId = ref<string | null>(null)

const activeSection = computed(() =>
  sections.find((section) => section.id === activeSectionId.value),
)

const visibleSections = computed(() => {
  if (filters.sectionTypes.length) {
    return sections.filter((section) => filters.sectionTypes.includes(section.type as SectionType))
  }
  return sections
})

function sectionHitCount(sectionId: string): number {
  return analysis.value.hits.filter((hit) => hit.sectionId === sectionId).length
}

function nestedHitsFor(hit: Hit): Hit[] {
  if (hit.kind === 'nested') return []
  return (analysis.value.byParagraph[hit.paragraphId] ?? []).filter(
    (item) => item.kind === 'nested' && item.enclosing?.key === hit.key,
  )
}

function onSelectHit(hit: Hit) {
  selectHit(hit)
}

function nestedCount(hit: Hit): number {
  if (hit.kind === 'nested') return 0
  return (analysis.value.byParagraph[hit.paragraphId] ?? []).filter(
    (item) => item.kind === 'nested' && item.enclosing?.key === hit.key,
  ).length
}

function tokenTitle(hit: Hit): string {
  const nested = hit.kind === 'nested' ? `（在“${hit.enclosing?.text}”内）` : ''
  const inner = nestedCount(hit) ? `，内含 ${nestedCount(hit)} 个短词命中` : ''
  return `${hit.ruleLabel} · ${KIND_LABELS[hit.kind]}${nested}${inner}`
}

function gotoSection(sectionId: string) {
  activeSectionId.value = sectionId
  const element = document.getElementById(`section-${sectionId}`)
  element?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function focusParagraph(paragraphId: string) {
  focusedParagraphId.value = paragraphId
  const section = CORPUS.sections.find((item) =>
    item.paragraphs.some((paragraph) => paragraph.id === paragraphId),
  )
  if (section && !filters.sectionTypes.length) activeSectionId.value = section.id
}

function onDecide(action: DecisionAction, replacement: string | undefined) {
  decide(action, { replacement })
}

function hasParagraphEdits(section: { paragraphs: { id: string; text: string }[] }): boolean {
  return section.paragraphs.some((paragraph) => texts[paragraph.id] !== baseText(paragraph.id))
}

function resetSectionParagraphs(section: { paragraphs: { id: string }[] }) {
  section.paragraphs.forEach((paragraph) => resetParagraph(paragraph.id))
  setNotice('本节段落已恢复为原文')
}

function onTokenClick(hit: Hit, paragraphId: string) {
  selectHit(hit)
  focusParagraph(paragraphId)
}

function formatTime(value: number): string {
  return new Date(value).toLocaleTimeString()
}

function confirmReset() {
  if (window.confirm('清空全部草稿与决定？此操作不可撤销。')) resetAll()
}

function downloadFile(name: string, mime: string, content: string) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

function onExportJson() {
  const payload = exportPayload()
  downloadFile(
    `term-decisions-${corpusVersion}.json`,
    'application/json',
    JSON.stringify(payload, null, 2),
  )
  setNotice('已导出正文与决定列表（JSON，含所属段落）')
}

function onExportCsv() {
  const payload = exportPayload()
  downloadFile(
    `term-decisions-${corpusVersion}.csv`,
    'text/csv;charset=utf-8',
    exportDecisionsCsv(payload),
  )
  setNotice('已导出决定列表（CSV，含段落与章节归属）')
}

function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    selectRelative(1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    selectRelative(-1)
  } else if (event.key === 'Escape') {
    selectKey(null)
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

watch(
  () => filters.sectionTypes,
  (types) => {
    if (types.length === 1) {
      const section = sections.find((item) => item.type === types[0])
      if (section) activeSectionId.value = section.id
    }
  },
)
</script>

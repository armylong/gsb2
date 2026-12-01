import { computed, reactive, ref, watch } from 'vue'
import {
  analyze,
  flattenParagraphs,
  paragraphTexts,
  segmentParagraph,
  summarizeHits,
} from '../core/engine'
import { CORPUS } from '../core/fixtures'
import { TERM_RULES } from '../core/glossary'
import {
  buildApplyPlan,
  createDecision,
  executeApply,
  relocateDecision,
  undoLast,
} from '../core/apply'
import { diffSegments } from '../core/diff'
import { buildExport } from '../core/export'
import type {
  ApplyResult,
  Decision,
  DecisionAction,
  Hit,
  HitKind,
  ReviewState,
  SectionType,
  UndoBatch,
} from '../core/types'
import { loadState, saveState, clearState, newDecisionId } from './persistence'

export interface HitFilters {
  sectionTypes: SectionType[]
  language: 'all' | 'zh' | 'en'
  kinds: HitKind[]
  query: string
  onlyUndecided: boolean
  showNested: boolean
}

const baseTexts = paragraphTexts(CORPUS)
const stored = loadState()

export const texts = reactive<Record<string, string>>({
  ...baseTexts,
  ...(stored.state?.texts ?? {}),
})
export const decisions = ref<Decision[]>(stored.state?.decisions ?? [])
export const undo = ref<UndoBatch[]>(stored.state?.undo ?? [])

export const paragraphs = flattenParagraphs(CORPUS.sections)
export const paragraphById = new Map(paragraphs.map((paragraph) => [paragraph.id, paragraph]))
export const sections = CORPUS.sections
export const rules = TERM_RULES
export const corpusVersion = CORPUS.version

export const filters = reactive<HitFilters>({
  sectionTypes: [],
  language: 'all',
  kinds: [],
  query: '',
  onlyUndecided: false,
  showNested: true,
})

export const analysis = computed(() => analyze(CORPUS, TERM_RULES, { ...texts }))
export const summary = computed(() => summarizeHits(analysis.value.hits))

export const decisionByKey = computed(() => {
  const map = new Map<string, Decision>()
  decisions.value.forEach((decision) => map.set(decision.key, decision))
  return map
})

function matchesFilters(hit: Hit, decision: Decision | undefined): boolean {
  if (filters.sectionTypes.length && !filters.sectionTypes.includes(hit.sectionType)) return false
  if (filters.language !== 'all' && hit.lang !== filters.language) return false
  if (filters.kinds.length && !filters.kinds.includes(hit.kind)) return false
  if (!filters.showNested && hit.kind === 'nested') return false
  if (filters.onlyUndecided) {
    if (hit.kind === 'preferred' || hit.kind === 'parenthetical' || hit.kind === 'nested') return false
    if (decision && decision.status !== 'pending') return false
  }
  const query = filters.query.trim().toLowerCase()
  if (query) {
    const paragraph = paragraphById.get(hit.paragraphId)
    const haystack = [
      hit.text,
      hit.ruleLabel,
      hit.ruleId,
      paragraph?.title ?? '',
      paragraph?.sectionTitle ?? '',
      hit.note ?? '',
    ]
      .join(' ')
      .toLowerCase()
    if (!haystack.includes(query)) return false
  }
  return true
}

export const filteredHits = computed(() =>
  analysis.value.hits.filter((hit) => matchesFilters(hit, decisionByKey.value.get(hit.key))),
)
export const filteredHitKeys = computed(() => new Set(filteredHits.value.map((hit) => hit.key)))

export const undecidedHits = computed(() =>
  analysis.value.hits.filter(
    (hit) => (hit.kind === 'replace' || hit.kind === 'allowed') && !decisionByKey.value.has(hit.key),
  ),
)

export const pendingDecisions = computed(() =>
  decisions.value.filter((decision) => decision.status === 'pending'),
)

export const plan = computed(() =>
  buildApplyPlan({
    decisions: decisions.value,
    texts: { ...texts },
    analysis: analysis.value,
    paragraphs,
  }),
)

export const conflictDecisionIds = computed(
  () => new Set(plan.value.conflicts.map((conflict) => conflict.decisionId)),
)

export const unresolvedCount = computed(
  () => undecidedHits.value.length + pendingDecisions.value.length + plan.value.conflicts.length,
)

export const selectedKey = ref<string | null>(null)
export const selectedHit = computed(() =>
  selectedKey.value ? analysis.value.byKey[selectedKey.value] ?? null : null,
)
export const selectedDecision = computed(() =>
  selectedKey.value ? decisionByKey.value.get(selectedKey.value) ?? null : null,
)

export const lastSavedAt = ref<number | null>(null)
export const saveError = ref<string | null>(stored.error ?? null)
export const loadMessage = ref<string | null>(stored.error ?? null)
export const restoredSummary = computed(() => {
  if (!stored.state) return null
  const pending = stored.state.decisions.filter((decision) => decision.status === 'pending').length
  const total = stored.state.decisions.length
  const editedIds = Object.keys(stored.state.texts).filter(
    (paragraphId) => baseTexts[paragraphId] !== undefined && stored.state!.texts[paragraphId] !== baseTexts[paragraphId],
  )
  if (!total && !editedIds.length) return null
  return `已从浏览器草稿恢复：${total} 条决定（其中待应用 ${pending} 条），${editedIds.length} 段正文已批改；未处理的命中仍可直接继续。`
})

export const lastAppliedBatch = ref<UndoBatch | null>(null)
export const lastApplyResult = ref<ApplyResult | null>(null)
export const notice = ref<string | null>(null)

let decisionCounter = 0
function nextDecisionId(now: number): string {
  decisionCounter += 1
  return newDecisionId(now, decisionCounter)
}

export function paragraphHits(paragraphId: string): Hit[] {
  return (analysis.value.byParagraph[paragraphId] ?? []).filter((hit) =>
    filteredHitKeys.value.has(hit.key),
  )
}

export function baseText(paragraphId: string): string {
  return baseTexts[paragraphId] ?? ''
}

export function paragraphTitle(paragraphId: string): string {
  return paragraphById.get(paragraphId)?.title ?? paragraphId
}

export function paragraphSegments(paragraphId: string, text: string) {
  return segmentParagraph(text, paragraphHits(paragraphId))
}

export function selectHit(hit: Hit | null) {
  selectedKey.value = hit ? hit.key : null
}

export function selectKey(key: string | null) {
  selectedKey.value = key
}

export function selectRelative(delta: number) {
  const list = filteredHits.value
  if (!list.length) return
  const currentIndex = list.findIndex((hit) => hit.key === selectedKey.value)
  const nextIndex =
    currentIndex === -1
      ? delta >= 0
        ? 0
        : list.length - 1
      : (currentIndex + delta + list.length) % list.length
  selectedKey.value = list[nextIndex].key
}

export function setNotice(message: string | null) {
  notice.value = message
  if (message) {
    window.setTimeout(() => {
      if (notice.value === message) notice.value = null
    }, 6000)
  }
}

export function decide(action: DecisionAction, options: { replacement?: string; note?: string } = {}) {
  const hit = selectedHit.value
  if (!hit || hit.kind === 'preferred' || hit.kind === 'nested') return
  const text = texts[hit.paragraphId]
  if (text === undefined) return
  const now = Date.now()
  const existing = decisionByKey.value.get(hit.key)
  const decision = createDecision(hit, action, text, {
    id: existing?.id ?? nextDecisionId(now),
    now,
    replacement: options.replacement,
    note: options.note,
  })
  decisions.value = [...decisions.value.filter((item) => item.key !== hit.key), decision]
  setNotice(action === 'keep' ? `已标记保留：${hit.text}` : `已选择替换：${hit.text} → ${decision.replacement}`)
}

export function decideHit(hit: Hit, action: DecisionAction, replacement?: string) {
  const text = texts[hit.paragraphId]
  if (text === undefined) return
  const now = Date.now()
  const existing = decisionByKey.value.get(hit.key)
  const decision = createDecision(hit, action, text, {
    id: existing?.id ?? nextDecisionId(now),
    now,
    replacement,
  })
  decisions.value = [...decisions.value.filter((item) => item.key !== hit.key), decision]
}

export function removeDecision(key: string) {
  decisions.value = decisions.value.filter((decision) => decision.key !== key)
  setNotice('已撤销该条待处理决定')
}

export function removeDecisionById(id: string) {
  decisions.value = decisions.value.filter((decision) => decision.id !== id)
}

export function relocateConflict(decisionId: string, start: number, end: number) {
  const decision = decisions.value.find((item) => item.id === decisionId)
  if (!decision) return
  const text = texts[decision.paragraphId]
  if (!text) return
  const matched = text.slice(start, end)
  const relocated = relocateDecision({ ...decision, matchedText: matched }, text, start)
  decisions.value = decisions.value.map((item) => (item.id === decision.id ? relocated : item))
  selectedKey.value = relocated.key
  setNotice(`已重新定位：${matched}（${start}-${end}）`)
}

export function updateParagraphText(paragraphId: string, value: string) {
  texts[paragraphId] = value
}

export function simulateNearbyEdit(hit: Hit) {
  const text = texts[hit.paragraphId]
  const insertAt = Math.min(text.length, hit.end + 4)
  texts[hit.paragraphId] = `${text.slice(0, insertAt)}〔临时改动〕${text.slice(insertAt)}`
  setNotice('已在命中附近插入“〔临时改动〕”，可到“批量应用”查看冲突提示')
}

export function resetParagraph(paragraphId: string) {
  if (paragraphId in baseTexts) texts[paragraphId] = baseTexts[paragraphId]
  setNotice('该段落已恢复为原文')
}

export function applyPlan(): ApplyResult {
  const result = executeApply(
    { texts: { ...texts }, decisions: decisions.value, undo: undo.value },
    plan.value,
    { now: Date.now() },
  )
  withState(result.state)
  lastAppliedBatch.value = result.batch
  lastApplyResult.value = result
  setNotice(
    `已应用替换 ${result.appliedCount} 处，保留 ${result.keptCount} 处${
      result.conflictCount ? `；${result.conflictCount} 处冲突仍需人工定位` : ''
    }`,
  )
  return result
}

export function undoLastBatch(): boolean {
  if (!undo.value.length) return false
  withState(undoLast({ texts: { ...texts }, decisions: decisions.value, undo: undo.value }))
  lastAppliedBatch.value = null
  lastApplyResult.value = null
  setNotice('已撤回上一批修改，正文与决定均已恢复')
  return true
}

export function resetAll() {
  Object.keys(texts).forEach((key) => {
    texts[key] = baseTexts[key]
  })
  decisions.value = []
  undo.value = []
  selectedKey.value = null
  lastAppliedBatch.value = null
  lastApplyResult.value = null
  clearState()
  setNotice('已清空全部草稿与决定')
}

export function resetFilters() {
  filters.sectionTypes = []
  filters.language = 'all'
  filters.kinds = []
  filters.query = ''
  filters.onlyUndecided = false
  filters.showNested = true
}

export function exportPayload() {
  return buildExport(
    CORPUS.version,
    paragraphs.map((paragraph) => ({
      id: paragraph.id,
      sectionId: paragraph.sectionId,
      sectionType: paragraph.sectionType,
      sectionTitle: paragraph.sectionTitle,
      title: paragraph.title,
      text: texts[paragraph.id],
    })),
    { texts: { ...texts }, decisions: decisions.value, undo: undo.value },
    new Date().toISOString(),
  )
}

export function lastBatchDiff() {
  const batch = lastAppliedBatch.value
  if (!batch) return []
  return batch.paragraphIds.map((paragraphId) => ({
    paragraphId,
    paragraphTitle: paragraphById.get(paragraphId)?.title ?? paragraphId,
    sectionTitle: paragraphById.get(paragraphId)?.sectionTitle ?? '',
    before: batch.beforeTexts[paragraphId],
    after: batch.afterTexts[paragraphId],
    segments: diffSegments(batch.beforeTexts[paragraphId], batch.afterTexts[paragraphId]),
  }))
}

function withState(next: ReviewState) {
  Object.assign(texts, next.texts)
  decisions.value = next.decisions
  undo.value = next.undo
}

watch(
  [texts, decisions, undo],
  () => {
    const result = saveState({ texts: { ...texts }, decisions: decisions.value, undo: undo.value })
    if (result.ok) {
      lastSavedAt.value = Date.now()
      saveError.value = null
    } else {
      saveError.value = result.error ?? '保存失败'
    }
  },
  { deep: true },
)

/**
 * 全局应用状态与动作（Vue reactive 单例 + 快照式撤销/重做 + localStorage 草稿）。
 * 历史快照同时包含 docs（文字、标注、建议、残档）与 problems，
 * 因此撤销/重做会把「文字和位置」一起还原。
 */
import { reactive } from 'vue'
import type {
  Annotation,
  MarkDraft,
  PersistedState,
  Problem,
  PreviewSource,
  Proposal,
  ScriptDoc,
  ToastItem,
} from './core/types'
import { buildSampleDocs, READING_HINTS } from './data/sample'
import { remapMarks, uid, type LostMark } from './core/text'
import { diffAnnotationSets, planOverlap, type OverlapImpact } from './core/marks'
import { clearPersisted, loadPersisted, persist } from './core/storage'

interface Snapshot {
  docs: ScriptDoc[]
  problems: Problem[]
}

export interface OverlapDialogState {
  draft: MarkDraft
  reading: string
  impacts: OverlapImpact[]
}

export interface FocusRequest {
  nonce: number
  docId: string
  paragraphId: string
  start: number
  end: number
  source: 'problem' | 'chip' | 'diff' | 'locate'
}

function defaultUi(): PersistedState['ui'] {
  return {
    activeDocId: '',
    activeParagraphId: null,
    previewSource: 'mine',
    problemDrawerOpen: false,
    showReadings: true,
  }
}

export const state = reactive({
  ready: false,
  restored: false,
  docs: [] as ScriptDoc[],
  problems: [] as Problem[],
  ui: defaultUi(),
  toasts: [] as ToastItem[],
  markDraft: null as MarkDraft | null,
  overlapDialog: null as OverlapDialogState | null,
  focusRequest: null as FocusRequest | null,
  canUndo: false,
  canRedo: false,
  savedAt: 0,
  hintMap: {} as Record<string, string>,
})

/* ---------------- 历史栈 ---------------- */

let past: Snapshot[] = []
let future: Snapshot[] = []
const HISTORY_LIMIT = 120

function capture(): Snapshot {
  return JSON.parse(JSON.stringify({ docs: state.docs, problems: state.problems })) as Snapshot
}

function syncHistoryFlags() {
  state.canUndo = past.length > 0
  state.canRedo = future.length > 0
}

/** 在一次离散动作前调用：把当前状态压入撤销栈 */
function pushHistory() {
  past.push(capture())
  if (past.length > HISTORY_LIMIT) past.shift()
  future = []
  syncHistoryFlags()
}

function applySnapshot(snap: Snapshot) {
  state.docs = snap.docs
  state.problems = snap.problems
  syncHistoryFlags()
  schedulePersist()
}

/* ---------------- 持久化（防抖） ---------------- */

let saveTimer: ReturnType<typeof setTimeout> | null = null

function flushPersist() {
  const data: PersistedState = {
    version: 1,
    savedAt: Date.now(),
    docs: state.docs,
    problems: state.problems,
    ui: state.ui,
  }
  persist(data)
  state.savedAt = data.savedAt
}

function schedulePersist() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(flushPersist, 350)
}

/* ---------------- Toast ---------------- */

let toastSeq = 0
export function pushToast(kind: ToastItem['kind'], text: string, ttl = 3800) {
  const id = ++toastSeq
  state.toasts.push({ id, kind, text })
  setTimeout(() => {
    const i = state.toasts.findIndex((t) => t.id === id)
    if (i >= 0) state.toasts.splice(i, 1)
  }, ttl)
}

/* ---------------- 查询辅助 ---------------- */

export function findDoc(docId: string): ScriptDoc | undefined {
  return state.docs.find((d) => d.id === docId)
}

export function findParagraph(paragraphId: string): { doc: ScriptDoc; para: ScriptDoc['paragraphs'][number] } | undefined {
  for (const doc of state.docs) {
    const para = doc.paragraphs.find((p) => p.id === paragraphId)
    if (para) return { doc, para }
  }
  return undefined
}

export function activeParagraph() {
  return state.ui.activeParagraphId ? findParagraph(state.ui.activeParagraphId) : undefined
}

export function openProblems(): Problem[] {
  return state.problems.filter((p) => p.status === 'open')
}

export function problemsForParagraph(paragraphId: string): Problem[] {
  return state.problems.filter((p) => p.paragraphId === paragraphId && p.status === 'open')
}

export function openProblemCountForDoc(docId: string): number {
  const ids = new Set(findDoc(docId)?.paragraphs.map((p) => p.id) ?? [])
  return state.problems.filter((p) => p.status === 'open' && ids.has(p.paragraphId)).length
}

export function readingHintFor(selected: string): string | undefined {
  const exact = state.hintMap[selected] ?? READING_HINTS[selected]
  if (exact) return exact
  const nfc = selected.normalize('NFC')
  return state.hintMap[nfc] ?? READING_HINTS[nfc]
}

/* ---------------- 初始化 / 重置 ---------------- */

export function initStore() {
  if (state.ready) return
  const loaded = loadPersisted()
  if (loaded && Array.isArray(loaded.docs) && loaded.docs.length > 0) {
    state.docs = loaded.docs
    state.problems = Array.isArray(loaded.problems) ? loaded.problems : []
    state.ui = { ...defaultUi(), ...loaded.ui, problemDrawerOpen: false }
    state.restored = true
    if (!state.ui.activeDocId || !findDoc(state.ui.activeDocId)) {
      state.ui.activeDocId = state.docs[0].id
      state.ui.activeParagraphId = state.docs[0].paragraphs[0]?.id ?? null
    }
    if (!state.ui.activeParagraphId) {
      state.ui.activeParagraphId = findDoc(state.ui.activeDocId)?.paragraphs[0]?.id ?? null
    }
    flushPersist()
  } else {
    state.docs = buildSampleDocs()
    state.problems = []
    state.ui = { ...defaultUi(), activeDocId: state.docs[0].id, activeParagraphId: state.docs[0].paragraphs[0].id }
    flushPersist()
  }
  state.hintMap = buildHintMap()
  state.ready = true
  if (state.restored) {
    const n = state.problems.filter((p) => p.status === 'open').length
    setTimeout(() => {
      pushToast('info', n > 0 ? `已恢复本地草稿，还有 ${n} 处待确认位置` : '已恢复上次的本地草稿')
    }, 500)
  }
}

function buildHintMap(): Record<string, string> {
  const map: Record<string, string> = {}
  for (const doc of state.docs) {
    for (const p of doc.paragraphs) {
      for (const a of p.annotations) {
        if (a.cover) map[a.cover] = a.reading
        map[a.cover.normalize('NFC')] = a.reading
      }
    }
  }
  return map
}

export function resetSample() {
  clearPersisted()
  past = []
  future = []
  state.docs = buildSampleDocs()
  state.problems = []
  state.markDraft = null
  state.overlapDialog = null
  state.focusRequest = null
  state.ui = { ...defaultUi(), activeDocId: state.docs[0].id, activeParagraphId: state.docs[0].paragraphs[0].id }
  state.hintMap = buildHintMap()
  syncHistoryFlags()
  flushPersist()
  pushToast('success', '已恢复内置示例稿件')
}

/* ---------------- 文档 / 段落导航 ---------------- */

export function setActiveDoc(docId: string) {
  if (state.ui.activeDocId === docId) return
  state.ui.activeDocId = docId
  const doc = findDoc(docId)
  state.ui.activeParagraphId = doc?.paragraphs[0]?.id ?? null
  state.ui.previewSource = 'mine'
  state.markDraft = null
  schedulePersist()
}

export function setActiveParagraph(paragraphId: string) {
  if (state.ui.activeParagraphId === paragraphId) return
  state.ui.activeParagraphId = paragraphId
  state.ui.previewSource = 'mine'
  const found = findParagraph(paragraphId)
  if (found && state.ui.activeDocId !== found.doc.id) state.ui.activeDocId = found.doc.id
  schedulePersist()
}

export function moveParagraph(paragraphId: string, dir: -1 | 1) {
  const found = findParagraph(paragraphId)
  if (!found) return
  const list = found.doc.paragraphs
  const i = list.findIndex((p) => p.id === paragraphId)
  const j = i + dir
  if (i < 0 || j < 0 || j >= list.length) return
  pushHistory()
  const [item] = list.splice(i, 1)
  list.splice(j, 0, item)
  schedulePersist()
}

export function setPreviewSource(source: PreviewSource) {
  state.ui.previewSource = source
  schedulePersist()
}

export function setShowReadings(v: boolean) {
  state.ui.showReadings = v
  schedulePersist()
}

export function setProblemDrawerOpen(open: boolean) {
  state.ui.problemDrawerOpen = open
}

/* ---------------- 光标 / 定位请求 ---------------- */

let focusNonce = 0
const selectionCache: Record<string, { start: number; end: number }> = {}

export function reportSelection(paragraphId: string, start: number, end: number) {
  selectionCache[paragraphId] = { start, end }
}

export function requestFocus(req: Omit<FocusRequest, 'nonce'>) {
  state.focusRequest = { ...req, nonce: ++focusNonce }
}

/** 撤销/重做后把焦点与选区还给当前段落 */
function refocusActiveAfterHistory() {
  const pid = state.ui.activeParagraphId
  if (!pid) return
  const sel = selectionCache[pid] ?? { start: 0, end: 0 }
  requestFocus({ docId: state.ui.activeDocId, paragraphId: pid, start: sel.start, end: sel.end, source: 'locate' })
}

/* ---------------- 原文编辑 + 标注跟位 ---------------- */

let textBurst: { paragraphId: string; at: number } | null = null
const BURST_COALESCE_MS = 1000
let lastProblemToastAt = 0

/**
 * 提交一次原文变化。
 * @param forceBoundary IME 候选确认 / 失焦等场景强制作为独立历史步
 */
export function commitParagraphText(paragraphId: string, newText: string, opts: { forceBoundary?: boolean } = {}) {
  const found = findParagraph(paragraphId)
  if (!found) return
  const para = found.para
  if (para.text === newText) return

  const now = Date.now()
  const coalesce =
    !opts.forceBoundary &&
    textBurst !== null &&
    textBurst.paragraphId === paragraphId &&
    now - textBurst.at < BURST_COALESCE_MS
  if (!coalesce) pushHistory()
  textBurst = { paragraphId, at: now }

  const oldText = para.text
  const oldAnns = para.annotations
  const outcome = remapMarks(oldText, newText, oldAnns)

  para.text = newText
  para.annotations = outcome.marks as Annotation[]

  const problemCount = ingestLost(found.doc.id, para, outcome.lost, outcome.orphanIds, oldAnns, now)

  state.hintMap = buildHintMap()
  schedulePersist()

  if (problemCount > 0 && now - lastProblemToastAt > 1800) {
    lastProblemToastAt = now
    pushToast('warn', `改稿导致 ${problemCount} 处标注的字被删/替换，已列入「待确认」`)
  }
}

/** 把重映射产生的丢失片段落成 Problem（整条丢失同时建 Orphan） */
function ingestLost(
  docId: string,
  para: ScriptDoc['paragraphs'][number],
  lost: LostMark[],
  orphanIds: string[],
  oldAnns: Annotation[],
  now: number,
): number {
  if (lost.length === 0) return 0
  for (const l of lost) {
    let orphanId: string | undefined
    if (l.fullyLost && orphanIds.includes(l.annotationId)) {
      orphanId = l.annotationId
      const old = oldAnns.find((a) => a.id === l.annotationId)
      if (old && !para.orphans.some((o) => o.id === old.id)) {
        para.orphans.push({
          id: old.id,
          reading: old.reading,
          origin: old.origin,
          lost: l.fragment,
          context: l.context,
          hint: l.hint,
          hintStart: l.hintStart,
          hintEnd: l.hintEnd,
          createdAt: now,
        })
      }
    }
    state.problems.push({
      id: uid('prob'),
      docId,
      paragraphId: para.id,
      annotationId: l.annotationId,
      orphanId,
      reading: l.reading,
      lostText: l.fragment,
      reason: l.reason,
      context: l.context,
      hint: l.hint,
      hintStart: l.hintStart,
      hintEnd: l.hintEnd,
      status: 'open',
      createdAt: now,
    })
  }
  return lost.length
}

/* ---------------- 标注草稿与重叠处理 ---------------- */

export function openMarkDraft(draft: MarkDraft) {
  state.markDraft = draft
  state.ui.activeParagraphId = draft.paragraphId
  const found = findParagraph(draft.paragraphId)
  if (found) state.ui.activeDocId = found.doc.id
}

export function closeMarkDraft() {
  state.markDraft = null
}

/** 浮层里点「确认」：有重叠则弹出影响确认框，否则直接写入 */
export function submitMarkDraft(readingRaw: string): boolean {
  const draft = state.markDraft
  if (!draft) return false
  const reading = readingRaw.trim()
  if (!reading) {
    pushToast('warn', '请先填写读音再确认')
    return false
  }
  const found = findParagraph(draft.paragraphId)
  if (!found) return false
  const para = found.para

  // 编辑已有标注的读音：直接更新（范围沿用草稿）
  if (draft.editAnnId) {
    pushHistory()
    const ann = para.annotations.find((a) => a.id === draft.editAnnId)
    if (ann) {
      ann.reading = reading
      ann.start = draft.start
      ann.end = draft.end
      ann.cover = draft.selected
      ann.updatedAt = Date.now()
    }
    state.markDraft = null
    state.hintMap = buildHintMap()
    schedulePersist()
    pushToast('success', '读音已修改')
    return true
  }

  const impacts = planOverlap(para.annotations, draft.start, draft.end)
  if (impacts.length > 0) {
    state.overlapDialog = { draft: { ...draft }, reading, impacts }
    return true
  }
  applyMarkDraft(draft, reading, null)
  return true
}

/** 重叠确认框：取消（保留浮层与已填读音） */
export function cancelOverlapDialog() {
  state.overlapDialog = null
}

/** 重叠确认框：明确改成新标法 */
export function confirmOverlapDialog() {
  const dlg = state.overlapDialog
  if (!dlg) return
  applyMarkDraft(dlg.draft, dlg.reading, dlg.impacts)
}

function applyMarkDraft(draft: MarkDraft, reading: string, impacts: OverlapImpact[] | null) {
  const found = findParagraph(draft.paragraphId)
  if (!found) return
  const para = found.para
  const now = Date.now()

  pushHistory()

  if (impacts && impacts.length > 0) {
    const impactByAnn = new Map(impacts.map((i) => [i.existing.id, i]))
    const next: Annotation[] = []
    for (const ann of para.annotations) {
      const impact = impactByAnn.get(ann.id)
      if (!impact) {
        next.push(ann)
        continue
      }
      // 旧标注被新范围扣掉重叠后，残段按原读音保留为独立标注
      for (const r of impact.residuals) {
        next.push({
          id: uid('ann'),
          start: r.start,
          end: r.end,
          cover: r.cover,
          origin: r.origin,
          reading: r.reading,
          createdAt: now,
          updatedAt: now,
        })
      }
    }
    para.annotations = next
  }

  para.annotations.push({
    id: uid('ann'),
    start: draft.start,
    end: draft.end,
    cover: draft.selected,
    origin: draft.selected,
    reading,
    createdAt: now,
    updatedAt: now,
  })

  if (draft.problemId) {
    resolveProblemById(draft.problemId, now, /* silent */ true)
    cleanupOrphans(para)
  }

  state.markDraft = null
  state.overlapDialog = null
  state.hintMap = buildHintMap()
  schedulePersist()
  pushToast(
    'success',
    impacts ? `已改成新标法，${impacts.length} 条重叠标注已按范围拆分/替换` : '标注已添加',
  )
}

export function deleteAnnotation(paragraphId: string, annId: string) {
  const found = findParagraph(paragraphId)
  if (!found) return
  pushHistory()
  found.para.annotations = found.para.annotations.filter((a) => a.id !== annId)
  state.hintMap = buildHintMap()
  schedulePersist()
  pushToast('info', '标注已删除（可撤销）')
}

/** 点击预览里的 ruby / 芯片：在左栏选中对应文字 */
export function locateAnnotation(paragraphId: string, annId: string) {
  const found = findParagraph(paragraphId)
  const ann = found?.para.annotations.find((a) => a.id === annId)
  if (!found || !ann) return
  state.ui.activeParagraphId = paragraphId
  state.ui.activeDocId = found.doc.id
  requestFocus({ docId: found.doc.id, paragraphId, start: ann.start, end: ann.end, source: 'chip' })
}

/* ---------------- 问题列表 ---------------- */

export function locateProblem(p: Problem) {
  state.ui.activeDocId = p.docId
  state.ui.activeParagraphId = p.paragraphId
  state.ui.problemDrawerOpen = false
  requestFocus({ docId: p.docId, paragraphId: p.paragraphId, start: p.hintStart, end: p.hintEnd, source: 'problem' })
  schedulePersist()
}

/** 从问题发起「用原读音重标」：把浮层开到 hint 选区上 */
export function remarkFromProblem(p: Problem) {
  state.ui.activeDocId = p.docId
  state.ui.activeParagraphId = p.paragraphId
  state.ui.problemDrawerOpen = false
  requestFocus({ docId: p.docId, paragraphId: p.paragraphId, start: p.hintStart, end: p.hintEnd, source: 'problem' })
  state.markDraft = {
    docId: p.docId,
    paragraphId: p.paragraphId,
    start: p.hintStart,
    end: p.hintEnd,
    selected: p.hint,
    left: 0,
    top: 0,
    problemId: p.id,
    orphanId: p.orphanId,
    prefillReading: p.reading,
    floating: true,
  }
}

export function resolveProblem(pid: string) {
  pushHistory()
  resolveProblemById(pid, Date.now(), false)
  const p = state.problems.find((x) => x.id === pid)
  if (p) {
    const found = findParagraph(p.paragraphId)
    if (found) cleanupOrphans(found.para)
  }
  schedulePersist()
}

function resolveProblemById(pid: string, now: number, _silent: boolean) {
  const p = state.problems.find((x) => x.id === pid)
  if (p && p.status === 'open') {
    p.status = 'resolved'
    p.resolvedAt = now
  }
}

/** 某 orphan 的所有问题都解决后，移除残档 */
function cleanupOrphans(para: ScriptDoc['paragraphs'][number]) {
  para.orphans = para.orphans.filter((o) => {
    const related = state.problems.filter((p) => p.orphanId === o.id)
    return related.length > 0 && related.every((p) => p.status === 'open')
  })
}

/* ---------------- 同事建议标法 ---------------- */

/** 把建议项从基准文本映射到当前文本，供预览/差异比较 */
export function resolveProposalMarks(para: ScriptDoc['paragraphs'][number], prop: Proposal) {
  const outcome = remapMarks(prop.baseText, para.text, prop.items)
  return { marks: outcome.marks, lost: outcome.lost }
}

export function adoptProposal(paragraphId: string, proposalId: string) {
  const found = findParagraph(paragraphId)
  if (!found) return
  const para = found.para
  const prop = para.proposals.find((p) => p.id === proposalId)
  if (!prop) return

  pushHistory()
  const now = Date.now()
  const outcome = remapMarks(prop.baseText, para.text, prop.items)
  para.annotations = outcome.marks.map((m) => ({
    id: uid('ann'),
    start: m.start,
    end: m.end,
    cover: m.cover,
    origin: m.cover,
    reading: m.reading,
    createdAt: now,
    updatedAt: now,
    proposalId: prop.id,
  }))
  if (outcome.lost.length > 0) {
    ingestLost(found.doc.id, para, outcome.lost, outcome.orphanIds, para.annotations, now)
  }
  para.adoptedProposalId = prop.id
  state.ui.previewSource = 'mine'
  state.hintMap = buildHintMap()
  schedulePersist()
  pushToast('success', `已采用同事标法「${prop.title}」，文字与位置可一起撤销`)
}

/** 供差异面板使用：当前标注 vs 某建议解析结果 */
export function proposalDiff(paragraphId: string, proposalId: string) {
  const found = findParagraph(paragraphId)
  if (!found) return null
  const prop = found.para.proposals.find((p) => p.id === proposalId)
  if (!prop) return null
  const { marks } = resolveProposalMarks(found.para, prop)
  return diffAnnotationSets(found.para.annotations, marks)
}

/* ---------------- 撤销 / 重做 ---------------- */

export function undo() {
  const snap = past.pop()
  if (!snap) return
  future.push(capture())
  applySnapshot(snap)
  textBurst = null
  state.markDraft = null
  state.overlapDialog = null
  refocusActiveAfterHistory()
  pushToast('info', '已撤销（文字与标注位置一起还原）', 1800)
}

export function redo() {
  const snap = future.pop()
  if (!snap) return
  past.push(capture())
  applySnapshot(snap)
  textBurst = null
  state.markDraft = null
  state.overlapDialog = null
  refocusActiveAfterHistory()
  pushToast('info', '已重做', 1800)
}

export function flushNow() {
  if (saveTimer) clearTimeout(saveTimer)
  flushPersist()
}

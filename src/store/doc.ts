import { computed, reactive } from 'vue'
import type {
  BlockedReason,
  DocState,
  DropTarget,
  HistoryEntry,
  PracticeRuntime,
  Toast,
  TocNode,
} from '../types'
import { BUILTIN_MANUALS, getManual } from '../data/manuals'
import {
  cloneDoc,
  cloneTree,
  computeStepTarget,
  contiguousBlock,
  createInitialDoc,
  describeTarget,
  evaluateMove,
  findNode,
  flattenPages,
  sameTree,
} from '../engine/tree'

const STORAGE_KEY = 'workshop-toc-reorder:v1'

interface PersistedManual {
  tree: TocNode[]
  expanded: string[]
  savedAt: number
}

interface PersistShape {
  version: 1
  activeManualId: string
  manuals: Record<string, PersistedManual>
}

interface ManualSession {
  past: HistoryEntry[]
  future: HistoryEntry[]
}

interface BlockedNotice extends BlockedReason {
  at: number
}

interface StoreShape {
  activeManualId: string
  docs: Record<string, DocState>
  baselines: Record<string, TocNode[]>
  savedAt: Record<string, number | null>
  sessions: Record<string, ManualSession>
  toasts: Toast[]
  compareOpen: boolean
  compareEntryId: number | null
  helpOpen: boolean
  practiceCenterOpen: boolean
  practice: PracticeRuntime | null
  blockedNotice: BlockedNotice | null
  flashIds: string[]
  lastEntryId: number | null
  ready: boolean
}

function readStorage(): PersistShape | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as PersistShape
    if (data && data.version === 1 && typeof data.manuals === 'object') return data
    return null
  } catch {
    return null
  }
}

const persisted = readStorage()

const docs: Record<string, DocState> = {}
const baselines: Record<string, TocNode[]> = {}
const savedAt: Record<string, number | null> = {}
const sessions: Record<string, ManualSession> = {}

for (const manual of BUILTIN_MANUALS) {
  const firstChapterId = manual.tree.find((n) => n.kind === 'chapter')?.id ?? null
  const saved = persisted?.manuals[manual.id]
  if (saved && Array.isArray(saved.tree)) {
    docs[manual.id] = {
      tree: cloneTree(saved.tree),
      expanded: Array.isArray(saved.expanded) && saved.expanded.length > 0
        ? [...saved.expanded]
        : [...manual.defaultExpanded],
      selection: [],
      activeChapterId: firstChapterId,
      focusedId: null,
    }
    baselines[manual.id] = cloneTree(saved.tree)
    savedAt[manual.id] = typeof saved.savedAt === 'number' ? saved.savedAt : null
  } else {
    docs[manual.id] = createInitialDoc(manual.tree, manual.defaultExpanded, firstChapterId)
    baselines[manual.id] = cloneTree(manual.tree)
    savedAt[manual.id] = null
  }
  sessions[manual.id] = { past: [], future: [] }
}

const initialActive =
  persisted?.activeManualId && BUILTIN_MANUALS.some((m) => m.id === persisted.activeManualId)
    ? persisted.activeManualId
    : BUILTIN_MANUALS[0].id

export const store = reactive<StoreShape>({
  activeManualId: initialActive,
  docs,
  baselines,
  savedAt,
  sessions,
  toasts: [],
  compareOpen: false,
  compareEntryId: null,
  helpOpen: false,
  practiceCenterOpen: false,
  practice: null,
  blockedNotice: null,
  flashIds: [],
  lastEntryId: null,
  ready: true,
})

let historySeq = 1
let toastSeq = 1
let flashTimer: ReturnType<typeof setTimeout> | null = null

/* ---------------------------------- Toast ---------------------------------- */

export function dismissToast(id: number): void {
  const i = store.toasts.findIndex((t) => t.id === id)
  if (i >= 0) store.toasts.splice(i, 1)
}

export function pushToast(t: Omit<Toast, 'id'>): number {
  const id = toastSeq += 1
  // 同组通知合并：连续键盘移动 / 连续拦截时只保留最新一条
  if (t.group) {
    const existingIndex = store.toasts.findIndex((x) => x.group === t.group)
    if (existingIndex >= 0) store.toasts.splice(existingIndex, 1)
  }
  store.toasts.push({ ...t, id })
  // 兜底上限，防止任何情况下通知堆满头屏
  while (store.toasts.length > 4) store.toasts.shift()
  setTimeout(() => dismissToast(id), 6500)
  return id
}

/* ---------------------------------- 派生状态 ---------------------------------- */

export function activeDoc(): DocState {
  return store.docs[store.activeManualId]
}

export function activeSession(): ManualSession {
  return store.sessions[store.activeManualId]
}

/** 当前工作树相对上次保存基线是否有改动 */
export const isDirty = computed(() => {
  const doc = store.docs[store.activeManualId]
  const base = store.baselines[store.activeManualId]
  if (!doc || !base) return false
  return !sameTree(doc.tree, base)
})

export function findEntry(id: number | null): HistoryEntry | null {
  if (id === null) return null
  const s = activeSession()
  return s.past.find((e) => e.id === id) ?? s.future.find((e) => e.id === id) ?? null
}

/** 当前状态对应的最近一个已应用调整组（用于右侧面板的精确变化标注） */
export function currentEntry(): HistoryEntry | null {
  const s = activeSession()
  return s.past.length > 0 ? s.past[s.past.length - 1] : null
}

/* ---------------------------------- 视图状态 ---------------------------------- */

export function setFocused(id: string | null): void {
  activeDoc().focusedId = id
}

export function toggleChapter(id: string): void {
  const doc = activeDoc()
  const set = new Set(doc.expanded)
  if (set.has(id)) set.delete(id)
  else set.add(id)
  doc.expanded = [...set]
}

export function expandChapter(id: string): void {
  const doc = activeDoc()
  if (!doc.expanded.includes(id)) doc.expanded = [...doc.expanded, id]
}

export function collapseChapter(id: string): void {
  const doc = activeDoc()
  doc.expanded = doc.expanded.filter((x) => x !== id)
}

export function setActiveChapter(id: string | null): void {
  activeDoc().activeChapterId = id
}

/* ---------------------------------- 选区 ---------------------------------- */

/** 按全书发布顺序排序页面 id */
function orderByLinear(doc: DocState, ids: string[]): string[] {
  const order = new Map(flattenPages(doc.tree).map((p) => [p.id, p.index]))
  return [...ids].filter((id) => order.has(id)).sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
}

export function setSelection(ids: string[]): void {
  activeDoc().selection = orderByLinear(activeDoc(), ids)
}

export function clearSelection(): void {
  activeDoc().selection = []
}

export function togglePageSelection(id: string): void {
  const doc = activeDoc()
  if (doc.selection.includes(id)) {
    doc.selection = doc.selection.filter((x) => x !== id)
  } else {
    doc.selection = orderByLinear(doc, [...doc.selection, id])
  }
}

/** Shift+点击 / Shift+方向键 的连选：返回锚点到目标页之间的连续页面 id */
export function rangeSelection(anchorId: string, targetId: string): string[] {
  const doc = activeDoc()
  const pages = flattenPages(doc.tree)
  const ai = pages.findIndex((p) => p.id === anchorId)
  const ti = pages.findIndex((p) => p.id === targetId)
  if (ai < 0 || ti < 0) return [targetId]
  const [lo, hi] = ai <= ti ? [ai, ti] : [ti, ai]
  return pages.slice(lo, hi + 1).map((p) => p.id)
}

/* ---------------------------------- 手册切换 / 重置 / 保存 ---------------------------------- */

/** 仅供练习初始化使用：静默切换手册（不退出练习） */
export function setActiveManualRaw(id: string): void {
  store.activeManualId = id
  store.blockedNotice = null
  store.compareOpen = false
}

export function switchManual(id: string): void {
  if (id === store.activeManualId) return
  store.activeManualId = id
  store.compareOpen = false
  store.blockedNotice = null
  if (store.practice) store.practice = null
}

export function resetManual(): void {
  const manual = getManual(store.activeManualId)
  const firstChapterId = manual.tree.find((n) => n.kind === 'chapter')?.id ?? null
  store.docs[manual.id] = createInitialDoc(manual.tree, manual.defaultExpanded, firstChapterId)
  store.sessions[manual.id] = { past: [], future: [] }
  store.lastEntryId = null
  store.blockedNotice = null
  store.flashIds = []
  pushToast({
    kind: 'info',
    title: '已恢复内置目录',
    message: '工作区回到该手册的初始结构；已保存的发布基线不受影响，再次点「保存」才会覆盖。',
  })
}

export function saveActive(): void {
  const id = store.activeManualId
  const doc = store.docs[id]
  const shape = readStorage() ?? { version: 1 as const, activeManualId: id, manuals: {} }
  const now = Date.now()
  shape.version = 1
  shape.activeManualId = id
  shape.manuals[id] = { tree: cloneTree(doc.tree), expanded: [...doc.expanded], savedAt: now }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(shape))
  } catch (e) {
    pushToast({ kind: 'error', title: '保存失败', message: `浏览器本地存储不可用：${String(e)}` })
    return
  }
  store.baselines[id] = cloneTree(doc.tree)
  store.savedAt[id] = now
  pushToast({
    kind: 'success',
    group: 'save',
    title: '已保存到本地浏览器',
    message: '刷新页面后会继续使用这份目录（含展开状态）。',
  })
}

export function formatTime(ts: number | null): string {
  if (!ts) return '尚未保存'
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/* ---------------------------------- 对比 / 弹层 ---------------------------------- */

export function openCompare(entryId: number | null = null): void {
  store.compareEntryId = entryId ?? store.lastEntryId
  store.compareOpen = true
}

export function closeCompare(): void {
  store.compareOpen = false
}

/* ---------------------------------- 练习事件钩子（由 practice/drills.ts 注册） ---------------------------------- */

export const practiceHooks: {
  onBlocked?: (reason: BlockedReason) => void
  onCommitted?: (entry: HistoryEntry) => void
} = {}

/* ---------------------------------- 移动提交（拖拽 / 键盘共用） ---------------------------------- */

export type CommitResult = 'committed' | 'blocked' | 'noop'

function flashIds(ids: string[]): void {
  store.flashIds = [...ids]
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = setTimeout(() => {
    store.flashIds = []
  }, 2600)
}

export interface CommitMoveRequest {
  movedIds: string[]
  target: DropTarget
  /** 拖放场景传入拖拽开始时的完整快照，使撤销能连同拖拽前的展开状态一起恢复 */
  before?: DocState | null
  label?: string
}

export function commitMove(req: CommitMoveRequest): CommitResult {
  const manualId = store.activeManualId
  const doc = store.docs[manualId]
  const evaluation = evaluateMove(doc, req.movedIds, req.target)

  if (!evaluation.ok) {
    store.blockedNotice = { ...evaluation.reason, at: Date.now() }
    pushToast({
      kind: 'error',
      group: 'move-blocked',
      title: '移动被规则挡住，选区已保留',
      message: evaluation.reason.rule ? evaluation.reason.rule.name : evaluation.reason.message,
    })
    practiceHooks.onBlocked?.(evaluation.reason)
    return 'blocked'
  }

  if (evaluation.noop) return 'noop'

  const before = req.before ? cloneDoc(req.before) : cloneDoc(doc)
  const ordered =
    contiguousBlock(flattenPages(before.tree), req.movedIds)?.map((p) => p.id) ?? [...req.movedIds]

  const after: DocState = {
    tree: evaluation.tree,
    expanded: evaluation.expanded,
    selection: ordered,
    activeChapterId: doc.activeChapterId,
    focusedId: doc.focusedId,
  }

  const label =
    req.label ?? `移动 ${ordered.length} 页 · ${describeTarget(before.tree, req.target)}`

  const entry: HistoryEntry = {
    id: (historySeq += 1),
    label,
    movedIds: ordered,
    before,
    after: cloneDoc(after),
    at: Date.now(),
  }

  const session = activeSession()
  session.past.push(entry)
  session.future.length = 0

  Object.assign(doc, after)
  store.lastEntryId = entry.id
  store.blockedNotice = null
  flashIds(ordered)

  pushToast({
    kind: 'success',
    group: 'move',
    title: `已移动 ${ordered.length} 页`,
    message: label,
    actionLabel: '查看前后对比',
    action: () => openCompare(entry.id),
  })

  practiceHooks.onCommitted?.(entry)
  return 'committed'
}

/**
 * 键盘移动：把当前选区（相邻一组）或焦点所在单页，
 * 沿全书顺序上 / 下越过紧邻的一张页，落点与拖拽同构。
 */
export function keyboardMove(anchorId: string, dir: -1 | 1): CommitResult {
  const doc = activeDoc()
  const pages = flattenPages(doc.tree)

  // 焦点在章行上时没有可移动的页：给出明确引导
  const anchorFound = findNode(doc.tree, anchorId)
  if (anchorFound && anchorFound.node.kind === 'chapter') {
    pushToast({
      kind: 'info',
      group: 'move-chapter-focus',
      title: '章本身不能移动',
      message: '请先用 ↑/↓ 把焦点移到要调整的页（或用 Shift+方向键连选相邻页），再按 Alt+↑/↓；章用 ←/→ 折叠 / 展开。',
    })
    return 'noop'
  }

  let ids: string[]
  if (doc.selection.includes(anchorId)) {
    const block = contiguousBlock(pages, doc.selection)
    ids = block ? block.map((p) => p.id) : [anchorId]
  } else {
    ids = [anchorId]
  }

  const block = contiguousBlock(pages, ids)
  if (!block) {
    store.blockedNotice = {
      code: 'not-contiguous',
      rule: null,
      barrierNodeId: null,
      barrierTitle: null,
      message: '选中的页面不是相邻的一组，不能整体移动。请用 Shift+方向键 或 Shift+点击 连选相邻页。',
      at: Date.now(),
    }
    pushToast({ kind: 'error', group: 'move-blocked', title: '选区不相邻', message: store.blockedNotice.message })
    return 'blocked'
  }

  const target = computeStepTarget(doc.tree, block, dir)
  if (!target) {
    pushToast({
      kind: 'info',
      group: 'move-boundary',
      title: dir === -1 ? '已经到全书最前面' : '已经到全书最后面',
      message: '这个方向没有可越过的页面了。',
    })
    return 'noop'
  }

  const neighbor = target.type === 'gap' ? findNode(doc.tree, target.anchorId) : null
  const label =
    dir === -1
      ? `键盘上移一格 · 越过「${neighbor?.node.title ?? ''}」`
      : `键盘下移一格 · 越过「${neighbor?.node.title ?? ''}」`

  const result = commitMove({ movedIds: ids, target, label })
  if (result === 'committed') {
    doc.focusedId = anchorId
  }
  return result
}

/* ---------------------------------- 撤销 / 重做 ---------------------------------- */

export function undo(): boolean {
  const session = activeSession()
  const entry = session.past.pop()
  if (!entry) {
    pushToast({ kind: 'info', title: '没有可撤销的调整' })
    return false
  }
  session.future.push(entry)
  Object.assign(activeDoc(), cloneDoc(entry.before))
  store.lastEntryId = session.past.length > 0 ? session.past[session.past.length - 1].id : null
  store.blockedNotice = null
  pushToast({
    kind: 'info',
    group: 'history',
    title: `已撤销：${entry.label}`,
    message: '层级、顺序与展开状态已按这一组调整一并恢复。',
    actionLabel: '查看前后对比',
    action: () => openCompare(entry.id),
  })
  return true
}

export function redo(): boolean {
  const session = activeSession()
  const entry = session.future.pop()
  if (!entry) {
    pushToast({ kind: 'info', title: '没有可重做的调整' })
    return false
  }
  session.past.push(entry)
  Object.assign(activeDoc(), cloneDoc(entry.after))
  store.lastEntryId = entry.id
  store.blockedNotice = null
  flashIds(entry.movedIds)
  pushToast({ kind: 'success', group: 'history', title: `已重做：${entry.label}` })
  return true
}

export function dismissBlockedNotice(): void {
  store.blockedNotice = null
}

/** 供练习模块在初始化时整体替换某手册的工作区状态 */
export function replaceDocForPractice(manualId: string, doc: DocState): void {
  store.activeManualId = manualId
  store.docs[manualId] = doc
  store.sessions[manualId] = { past: [], future: [] }
  store.lastEntryId = null
  store.blockedNotice = null
  store.flashIds = []
  store.compareOpen = false
}

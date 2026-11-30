import { reactive } from 'vue'
import type {
  CategoryFilter,
  Confirmation,
  HandoverRecord,
  ListVersion,
  MergeIssue,
  PersistedDeskState,
  PersistedUiState,
  Side,
} from '../domain/types'
import { diffRecords, fingerprintRecord, normalizeName } from '../domain/record'
import {
  buildMergedSummary,
  confirmationId,
  makeSnapshots,
  validateMerge,
  type MergeContext,
  type MergedSummary,
} from '../domain/merge'
import type { MergeValidation } from '../domain/types'
import { reconcileConfirmations, resolveSource } from '../domain/confirmation'
import { deepClone } from '../domain/clone'

export interface DeskVersions {
  outgoing: readonly ListVersion[]
  incoming: readonly ListVersion[]
}

export interface DeskSnapshot {
  outgoingVersionId: string
  incomingVersionId: string
  confirmations: Confirmation[]
}

export interface DeskStorage {
  read(): string | null
  write(value: string): void
  clear(): void
}

export interface DeskState {
  versions: DeskVersions
  activeSide: Side
  filter: CategoryFilter
  outgoingVersionId: string
  incomingVersionId: string
  confirmations: Confirmation[]
  selectedOutgoingId: string | null
  selectedIncomingIds: string[]
  acknowledged: string[]
  cursor: Record<Side, string | null>
  past: DeskSnapshot[]
  future: DeskSnapshot[]
  traceRecordId: string | null
  notice: string | null
  restored: boolean
}

export interface CommitResult {
  ok: boolean
  message: string
}

const firstVersion = (versions: DeskVersions): { outgoing: string; incoming: string } => ({
  outgoing: versions.outgoing[0].id,
  incoming: versions.incoming[0].id,
})

function cloneWork(work: DeskSnapshot): DeskSnapshot {
  return {
    outgoingVersionId: work.outgoingVersionId,
    incomingVersionId: work.incomingVersionId,
    confirmations: deepClone(work.confirmations),
  }
}

function versionOf(list: readonly ListVersion[], id: string): ListVersion {
  const found = list.find((version) => version.id === id)
  if (!found) throw new Error(`版本不存在: ${id}`)
  return found
}

/** 所有确认组所占用的来源。已过期组仍占着来源，避免一组来源出现在两处。 */
function usedSources(confirmations: readonly Confirmation[]): {
  outgoing: Set<string>
  incoming: Set<string>
} {
  const outgoing = new Set<string>()
  const incoming = new Set<string>()
  for (const confirmation of confirmations) {
    outgoing.add(confirmation.outgoing.record.id)
    for (const source of confirmation.incoming) incoming.add(source.record.id)
  }
  return { outgoing, incoming }
}

/** 每个需确认项使用「问题码 + 具体来源」作为键，勾选随选择变化失效。 */
export function acknowledgmentKey(issue: MergeIssue, subjectId = ''): string {
  return `${issue.code}:${subjectId}`
}

export function acknowledgmentKeys(validation: MergeValidation): string[] {
  return validation.confirmNeeded.flatMap((issue) =>
    issue.subjectIds.length > 0
      ? issue.subjectIds.map((subjectId) => acknowledgmentKey(issue, subjectId))
      : [acknowledgmentKey(issue)],
  )
}

export function acknowledgmentLabel(
  issue: MergeIssue,
  subjectId: string,
  records: readonly HandoverRecord[],
): string {
  const record = records.find((entry) => entry.id === subjectId)
  if (!record) return issue.message
  switch (issue.code) {
    case 'batch-mismatch':
      return `${record.code}「${record.name}」批次为「${record.batch}」，我已核对实物属于同一批`
    case 'name-mismatch':
      return `${record.code}「${record.name}」名称与交出方仅部分相符，我已核对是同一物品`
    case 'quantity-over':
      return `接收合计超出交出数量（涉及 ${record.code}），超出部分我已另行处理`
    default:
      return `${issue.message}（涉及 ${record.code}）`
  }
}

export interface DeskStore {
  state: DeskState
  currentOutgoingVersion(): ListVersion
  currentIncomingVersion(): ListVersion
  records(side: Side): HandoverRecord[]
  visibleRecords(side: Side): HandoverRecord[]
  outgoingSelection(): HandoverRecord | null
  incomingSelection(): HandoverRecord[]
  validation(): MergeValidation
  mergedRows(): { confirmation: Confirmation; summary: MergedSummary }[]
  pendingRows(): { confirmation: Confirmation; summary: MergedSummary }[]
  activeConfirmations(): Confirmation[]
  expiredConfirmations(): Confirmation[]
  setFilter(filter: CategoryFilter): void
  setActiveSide(side: Side): void
  moveCursor(side: Side, delta: number): void
  toggleOutgoing(recordId: string): void
  toggleIncoming(recordId: string): void
  clearSelection(): void
  acknowledge(key: string): void
  unacknowledge(key: string): void
  acknowledgeAll(): void
  canCommit(): boolean
  commit(): CommitResult
  removeConfirmation(id: string): void
  reviewConfirmation(id: string): void
  loadVersion(side: Side, versionId: string): void
  undo(): boolean
  redo(): boolean
  canUndo(): boolean
  canRedo(): boolean
  trace(recordId: string | null): void
  dismissNotice(): void
  resetAll(): void
  persist(): void
  restore(): boolean
}

export interface CreateDeskOptions {
  versions: DeskVersions
  storage?: DeskStorage
  now?: () => Date
  initialVersionIds?: { outgoing: string; incoming: string }
}

function emptyStorage(): DeskStorage {
  return { read: () => null, write: () => {}, clear: () => {} }
}

export function createDesk(options: CreateDeskOptions): DeskStore {
  const { versions, storage = emptyStorage(), now = () => new Date() } = options
  const start = options.initialVersionIds ?? firstVersion(versions)

  const state = reactive<DeskState>({
    versions,
    activeSide: 'outgoing',
    filter: 'all',
    outgoingVersionId: start.outgoing,
    incomingVersionId: start.incoming,
    confirmations: [],
    selectedOutgoingId: null,
    selectedIncomingIds: [],
    acknowledged: [],
    cursor: { outgoing: null, incoming: null },
    past: [],
    future: [],
    traceRecordId: null,
    notice: null,
    restored: false,
  })

  const currentOutgoingVersion = () => versionOf(versions.outgoing, state.outgoingVersionId)
  const currentIncomingVersion = () => versionOf(versions.incoming, state.incomingVersionId)

  function records(side: Side): HandoverRecord[] {
    return side === 'outgoing' ? currentOutgoingVersion().records : currentIncomingVersion().records
  }

  function visibleRecords(side: Side): HandoverRecord[] {
    const all = records(side)
    return state.filter === 'all' ? all : all.filter((record) => record.category === state.filter)
  }

  function outgoingSelection(): HandoverRecord | null {
    if (!state.selectedOutgoingId) return null
    return records('outgoing').find((record) => record.id === state.selectedOutgoingId) ?? null
  }

  function incomingSelection(): HandoverRecord[] {
    return state.selectedIncomingIds
      .map((id) => records('incoming').find((record) => record.id === id))
      .filter((record): record is HandoverRecord => Boolean(record))
  }

  function validation(): MergeValidation {
    const used = usedSources(state.confirmations)
    const context: MergeContext = {
      usedOutgoingIds: used.outgoing,
      usedIncomingIds: used.incoming,
    }
    return validateMerge(outgoingSelection(), incomingSelection(), context)
  }

  function currentWork(): DeskSnapshot {
    return cloneWork({
      outgoingVersionId: state.outgoingVersionId,
      incomingVersionId: state.incomingVersionId,
      confirmations: state.confirmations,
    })
  }

  function pushUndo(): void {
    state.past.push(currentWork())
    state.future = []
  }

  function ensureCursor(side: Side): void {
    const visible = visibleRecords(side).filter((record) => record.id !== undefined)
    const cursor = state.cursor[side]
    if (cursor && visible.some((record) => record.id === cursor)) return
    state.cursor[side] = visible[0]?.id ?? null
  }

  function pruneSelection(): void {
    const allRecords = [...records('outgoing'), ...records('incoming')]
    if (state.selectedOutgoingId && !records('outgoing').some((record) => record.id === state.selectedOutgoingId)) {
      state.selectedOutgoingId = null
    }
    state.selectedIncomingIds = state.selectedIncomingIds.filter((id) =>
      records('incoming').some((record) => record.id === id),
    )
    if (state.traceRecordId && !allRecords.some((record) => record.id === state.traceRecordId)) {
      state.traceRecordId = null
    }
    const validAcks = new Set(acknowledgmentKeys(validation()))
    state.acknowledged = state.acknowledged.filter((key) => validAcks.has(key))
    for (const side of ['outgoing', 'incoming'] as const) {
      const cursor = state.cursor[side]
      if (cursor && !records(side).some((record) => record.id === cursor)) {
        state.cursor[side] = null
      }
      ensureCursor(side)
    }
  }

  function activeConfirmations(): Confirmation[] {
    return state.confirmations.filter((confirmation) => confirmation.status === 'active')
  }

  function expiredConfirmations(): Confirmation[] {
    return state.confirmations.filter((confirmation) => confirmation.status === 'expired')
  }

  function mergedRows(): { confirmation: Confirmation; summary: MergedSummary }[] {
    return state.confirmations.map((confirmation) => ({
      confirmation,
      summary: buildMergedSummary(confirmation),
    }))
  }

  function pendingRows(): { confirmation: Confirmation; summary: MergedSummary }[] {
    return mergedRows().filter(({ confirmation, summary }) => {
      if (confirmation.status !== 'active') return false
      return summary.uncoveredQty > 0 || summary.overQty > 0
    })
  }

  function setFilter(filter: CategoryFilter): void {
    state.filter = filter
    ensureCursor('outgoing')
    ensureCursor('incoming')
    persist()
  }

  function setActiveSide(side: Side): void {
    state.activeSide = side
    ensureCursor(side)
    persist()
  }

  function moveCursor(side: Side, delta: number): void {
    const visible = visibleRecords(side)
    if (visible.length === 0) {
      state.cursor[side] = null
      return
    }
    const currentIndex = visible.findIndex((record) => record.id === state.cursor[side])
    const base = currentIndex < 0 ? 0 : currentIndex
    const nextIndex = Math.max(0, Math.min(visible.length - 1, base + delta))
    state.cursor[side] = visible[nextIndex].id
    persist()
  }

  function toggleOutgoing(recordId: string): void {
    state.selectedOutgoingId = state.selectedOutgoingId === recordId ? null : recordId
    state.acknowledged = []
    persist()
  }

  function toggleIncoming(recordId: string): void {
    state.selectedIncomingIds = state.selectedIncomingIds.includes(recordId)
      ? state.selectedIncomingIds.filter((id) => id !== recordId)
      : [...state.selectedIncomingIds, recordId]
    state.acknowledged = []
    persist()
  }

  function clearSelection(): void {
    state.selectedOutgoingId = null
    state.selectedIncomingIds = []
    state.acknowledged = []
    persist()
  }

  function acknowledge(key: string): void {
    if (!state.acknowledged.includes(key)) state.acknowledged.push(key)
    persist()
  }

  function unacknowledge(key: string): void {
    state.acknowledged = state.acknowledged.filter((entry) => entry !== key)
    persist()
  }

  function acknowledgeAll(): void {
    state.acknowledged = acknowledgmentKeys(validation())
    persist()
  }

  function canCommit(): boolean {
    const result = validation()
    if (!result.canMerge) return false
    const keys = acknowledgmentKeys(result)
    return keys.every((key) => state.acknowledged.includes(key))
  }

  function commit(): CommitResult {
    const result = validation()
    if (!result.outgoing) return { ok: false, message: '请先在交出方选择一条记录' }
    if (result.blockers.length > 0) return { ok: false, message: result.blockers[0].message }
    if (!result.canMerge) return { ok: false, message: '当前选择还不能合并' }
    const missing = acknowledgmentKeys(result).filter((key) => !state.acknowledged.includes(key))
    if (missing.length > 0) {
      return { ok: false, message: `还有 ${missing.length} 项需要人工确认并勾选` }
    }

    const outgoing = result.outgoing
    const incoming = result.incoming
    const snapshots = makeSnapshots(outgoing, incoming)

    pushUndo()
    state.confirmations.push({
      id: confirmationId(outgoing, incoming),
      outgoing: snapshots.outgoing,
      incoming: snapshots.incoming,
      batchAcknowledged: result.confirmNeeded.some((entry) => entry.code === 'batch-mismatch'),
      acknowledgedIssues: result.confirmNeeded.map((entry) => entry.code),
      createdAt: now().toISOString(),
      confirmedWith: {
        outgoingVersionId: currentOutgoingVersion().id,
        incomingVersionId: currentIncomingVersion().id,
      },
      status: 'active',
      expiry: null,
      remaps: [],
    })
    state.selectedIncomingIds = []
    state.selectedOutgoingId = null
    state.acknowledged = []
    state.notice = null
    persist()
    return { ok: true, message: `已确认合并「${outgoing.name}」${incoming.length} 条来源` }
  }

  function removeConfirmation(id: string): void {
    const index = state.confirmations.findIndex((confirmation) => confirmation.id === id)
    if (index < 0) return
    pushUndo()
    state.confirmations.splice(index, 1)
    state.acknowledged = []
    state.notice = null
    persist()
  }

  /** 过期组重审：来源仍在则按当前清单重算并清除过期标记。 */
  function reviewConfirmation(id: string): void {
    const index = state.confirmations.findIndex((confirmation) => confirmation.id === id)
    if (index < 0) return
    const confirmation = state.confirmations[index]
    const out = resolveSource(currentOutgoingVersion(), confirmation.outgoing)
    const found = confirmation.incoming.map((snapshot) => resolveSource(currentIncomingVersion(), snapshot))
    if (!out || found.some((record) => !record)) {
      state.notice = '来源记录仍缺失，无法重审通过；请撤销该组后重新合并'
      persist()
      return
    }
    const incoming = found as HandoverRecord[]
    const others = state.confirmations.filter((entry) => entry.id !== id && entry.status === 'active')
    const result = validateMerge(out, incoming, {
      usedOutgoingIds: new Set(others.map((entry) => entry.outgoing.record.id)),
      usedIncomingIds: new Set(others.flatMap((entry) => entry.incoming.map((source) => source.record.id))),
    })
    if (result.blockers.length > 0) {
      state.notice = `重审未通过：${result.blockers[0].message}`
      persist()
      return
    }
    pushUndo()
    state.confirmations[index] = {
      ...confirmation,
      outgoing: { side: 'outgoing', record: deepClone(out), fingerprint: fingerprintRecord(out) },
      incoming: incoming.map((record) => ({
        side: 'incoming' as Side,
        record: deepClone(record),
        fingerprint: fingerprintRecord(record),
      })),
      batchAcknowledged:
        confirmation.batchAcknowledged ||
        result.confirmNeeded.some((entry) => entry.code === 'batch-mismatch'),
      status: 'active',
      expiry: null,
      remaps: confirmation.remaps,
    }
    state.notice = '已重审通过，该组恢复为有效'
    persist()
  }

  function loadVersion(side: Side, versionId: string): void {
    const target = side === 'outgoing' ? versions.outgoing : versions.incoming
    if (!target.some((version) => version.id === versionId)) return
    if ((side === 'outgoing' ? state.outgoingVersionId : state.incomingVersionId) === versionId) return
    pushUndo()
    if (side === 'outgoing') state.outgoingVersionId = versionId
    else state.incomingVersionId = versionId
    state.confirmations = reconcileConfirmations(state.confirmations, {
      outgoing: currentOutgoingVersion(),
      incoming: currentIncomingVersion(),
    })
    state.acknowledged = []
    state.notice = null
    pruneSelection()
    persist()
  }

  function applyWork(work: DeskSnapshot): void {
    state.outgoingVersionId = work.outgoingVersionId
    state.incomingVersionId = work.incomingVersionId
    state.confirmations = deepClone(work.confirmations)
    state.acknowledged = []
    pruneSelection()
    persist()
  }

  function undo(): boolean {
    if (state.past.length === 0) return false
    const previous = state.past.pop()!
    state.future.unshift(currentWork())
    state.notice = null
    applyWork(previous)
    return true
  }

  function redo(): boolean {
    if (state.future.length === 0) return false
    const next = state.future.shift()!
    state.past.push(currentWork())
    state.notice = null
    applyWork(next)
    return true
  }

  function canUndo(): boolean {
    return state.past.length > 0
  }

  function canRedo(): boolean {
    return state.future.length > 0
  }

  function trace(recordId: string | null): void {
    state.traceRecordId = recordId
    persist()
  }

  function dismissNotice(): void {
    state.notice = null
  }

  function resetAll(): void {
    // 「清空从头开始」是回到初始状态，不再保留可撤销历史。
    state.past = []
    state.future = []
    state.confirmations = []
    state.selectedOutgoingId = null
    state.selectedIncomingIds = []
    state.acknowledged = []
    state.outgoingVersionId = versions.outgoing[0].id
    state.incomingVersionId = versions.incoming[0].id
    state.notice = '已清空所有确认组，可从头核对'
    pruneSelection()
    persist()
  }

  function uiState(): PersistedUiState {
    return {
      activeSide: state.activeSide,
      filter: state.filter,
      outgoingCursorId: state.cursor.outgoing,
      incomingCursorId: state.cursor.incoming,
      selectedOutgoingId: state.selectedOutgoingId,
      selectedIncomingIds: [...state.selectedIncomingIds],
      acknowledged: [...state.acknowledged],
      traceRecordId: state.traceRecordId,
    }
  }

  function persist(): void {
    const payload: PersistedDeskState = {
      schemaVersion: 1,
      work: currentWork(),
      past: deepClone(state.past),
      future: deepClone(state.future),
      ui: uiState(),
      savedAt: now().toISOString(),
    }
    storage.write(JSON.stringify(payload))
  }

  function restore(): boolean {
    const raw = storage.read()
    state.restored = false
    if (!raw) return false
    let parsed: PersistedDeskState
    try {
      parsed = JSON.parse(raw) as PersistedDeskState
    } catch {
      storage.clear()
      return false
    }
    if (parsed.schemaVersion !== 1 || !parsed.work) {
      storage.clear()
      return false
    }
    const outgoingExists = versions.outgoing.some((version) => version.id === parsed.work.outgoingVersionId)
    const incomingExists = versions.incoming.some((version) => version.id === parsed.work.incomingVersionId)
    if (!outgoingExists || !incomingExists) {
      storage.clear()
      return false
    }
    state.outgoingVersionId = parsed.work.outgoingVersionId
    state.incomingVersionId = parsed.work.incomingVersionId
    state.confirmations = reconcileConfirmations(deepClone(parsed.work.confirmations ?? []), {
      outgoing: currentOutgoingVersion(),
      incoming: currentIncomingVersion(),
    })
    state.past = (parsed.past ?? []).map(cloneWork)
    state.future = (parsed.future ?? []).map(cloneWork)
    const ui = parsed.ui
    if (ui) {
      state.activeSide = ui.activeSide === 'incoming' ? 'incoming' : 'outgoing'
      state.filter = ui.filter ?? 'all'
      state.cursor.outgoing = ui.outgoingCursorId ?? null
      state.cursor.incoming = ui.incomingCursorId ?? null
      state.selectedOutgoingId = ui.selectedOutgoingId ?? null
      state.selectedIncomingIds = [...(ui.selectedIncomingIds ?? [])]
      state.acknowledged = [...(ui.acknowledged ?? [])]
      state.traceRecordId = ui.traceRecordId ?? null
    }
    state.restored = true
    pruneSelection()
    return true
  }

  ensureCursor('outgoing')
  ensureCursor('incoming')
  restore()

  return {
    state,
    currentOutgoingVersion,
    currentIncomingVersion,
    records,
    visibleRecords,
    outgoingSelection,
    incomingSelection,
    validation,
    mergedRows,
    pendingRows,
    activeConfirmations,
    expiredConfirmations,
    setFilter,
    setActiveSide,
    moveCursor,
    toggleOutgoing,
    toggleIncoming,
    clearSelection,
    acknowledge,
    unacknowledge,
    acknowledgeAll,
    canCommit,
    commit,
    removeConfirmation,
    reviewConfirmation,
    loadVersion,
    undo,
    redo,
    canUndo,
    canRedo,
    trace,
    dismissNotice,
    resetAll,
    persist,
    restore,
  }
}

export function makeMemoryStorage(initial: string | null = null): DeskStorage {
  let value = initial
  return {
    read: () => value,
    write: (next: string) => {
      value = next
    },
    clear: () => {
      value = null
    },
  }
}

export function browserStorage(key: string): DeskStorage {
  return {
    read: () => {
      try {
        return window.localStorage.getItem(key)
      } catch {
        return null
      }
    },
    write: (value: string) => {
      try {
        window.localStorage.setItem(key, value)
      } catch {
        /* 本地存储不可用时静默降级 */
      }
    },
    clear: () => {
      try {
        window.localStorage.removeItem(key)
      } catch {
        /* ignore */
      }
    },
  }
}

/** 两条记录的口径比较（界面差异表使用）。 */
export function compareSelection(
  outgoing: HandoverRecord | null,
  incoming: readonly HandoverRecord[],
): ReturnType<typeof diffRecords> {
  if (!outgoing) return []
  return diffRecords(outgoing, incoming)
}

export interface NameLineageRow {
  side: Side
  versionId: string
  versionLabel: string
  record: HandoverRecord
  /** 与上一版本同名同 id 记录相比的变化。 */
  changes: {
    qty?: { from: number; to: number }
    code?: { from: string; to: string }
    batch?: { from: string; to: string }
    note?: { from: string; to: string }
  }
  deletedInVersion?: boolean
  isCurrent: boolean
}

/**
 * 同一名称在全部版本中的来龙去脉，按修订时间排列。
 * 同一 id 在后续版本消失时补一行「已撤下」，避免看起来凭空丢失。
 */
export function nameLineage(
  versions: DeskVersions,
  currentIds: { outgoing: string; incoming: string },
  name: string,
): NameLineageRow[] {
  const target = normalizeName(name)
  if (!target) return []
  const rows: NameLineageRow[] = []
  for (const side of ['outgoing', 'incoming'] as const) {
    const currentId = currentIds[side]
    const list = side === 'outgoing' ? versions.outgoing : versions.incoming
    const previousById = new Map<string, HandoverRecord>()
    for (const version of list) {
      const matches = version.records.filter((record) => normalizeName(record.name) === target)
      const presentIds = new Set(matches.map((record) => record.id))
      for (const [id, previous] of previousById) {
        if (!presentIds.has(id)) {
          rows.push({
            side,
            versionId: version.id,
            versionLabel: version.shortLabel,
            record: previous,
            changes: {},
            deletedInVersion: true,
            isCurrent: false,
          })
          previousById.delete(id)
        }
      }
      for (const record of matches) {
        const previous = previousById.get(record.id)
        const changes: NameLineageRow['changes'] = {}
        if (previous) {
          if (previous.qty !== record.qty) changes.qty = { from: previous.qty, to: record.qty }
          if (previous.code !== record.code) changes.code = { from: previous.code, to: record.code }
          if (previous.batch !== record.batch) changes.batch = { from: previous.batch, to: record.batch }
          if (previous.note !== record.note) changes.note = { from: previous.note, to: record.note }
        }
        rows.push({
          side,
          versionId: version.id,
          versionLabel: version.shortLabel,
          record,
          changes,
          isCurrent: version.id === currentId,
        })
        previousById.set(record.id, record)
      }
    }
  }
  return rows
}

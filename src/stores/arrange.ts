/**
 * 全局安排状态（单例 reactive store，无 Pinia 依赖）。
 *
 * 铁律：draft / batch 都是基于 state.show 已提交数据的纯投影，
 * 在用户显式「提交 / 应用」之前，绝不修改 state.show.groups。
 */
import { computed, reactive } from 'vue'
import type {
  BatchSession,
  GroupDraft,
  LightGroup,
  PatchVersion,
  ToastTone,
  ViewId,
} from '../types'
import {
  DEMO_BATCH_IDS,
  SEED_REHEARSAL,
  SEED_SHOW,
  SPECS,
  ZONES,
} from '../data/seed'
import { evaluateDraft, findOccupant, detectCommittedConflicts } from '../domain/placement'
import {
  planBatch,
  proposalApplicable,
  revalidateProposal,
  type PlanOptions,
} from '../domain/planner'
import { diffVersions } from '../domain/diff'
import { buildWiringCsv, buildWiringRows, downloadText, timestampSlug } from '../domain/export'
import { clearLocalShow, loadShowFromLocal, saveShowToLocal } from '../domain/storage'

export interface Toast {
  id: number
  text: string
  tone: ToastTone
}

interface ArrangeState {
  rehearsal: PatchVersion
  show: PatchVersion
  zones: typeof ZONES
  specs: typeof SPECS
  view: ViewId
  selectedGroupId: string | null
  draft: GroupDraft | null
  /** 批量勾选的灯组 id（顺序即选择顺序） */
  selection: string[]
  batch: BatchSession | null
  batchDrawerOpen: boolean
  batchOptions: PlanOptions
  lookupZoneId: string
  lookupNumber: number | ''
  lookupResultId: string | null
  toasts: Toast[]
  savedAt: string | null
  restoredFromLocal: boolean
  hintVisible: boolean
  compareFilter: string
  compareHighlightId: string | null
}

const stored = loadShowFromLocal()

function cloneSeedShow(): PatchVersion {
  return structuredClone(SEED_SHOW)
}

const state = reactive<ArrangeState>({
  rehearsal: structuredClone(SEED_REHEARSAL),
  show: stored
    ? { id: 'show', label: '演出版', groups: stored.groups.map((g) => ({ ...g })) }
    : cloneSeedShow(),
  zones: ZONES,
  specs: SPECS,
  view: 'board',
  selectedGroupId: null,
  draft: null,
  selection: [],
  batch: null,
  batchDrawerOpen: false,
  batchOptions: { targetZoneId: null, order: 'width-desc' },
  lookupZoneId: ZONES[0]?.id ?? 'z-front',
  lookupNumber: 1,
  lookupResultId: null,
  toasts: [],
  savedAt: stored?.savedAt ?? null,
  restoredFromLocal: !!stored,
  hintVisible: true,
  compareFilter: 'changed',
  compareHighlightId: null,
})

let toastSeq = 0

function notify(text: string, tone: ToastTone = 'info'): void {
  const id = ++toastSeq
  state.toasts.push({ id, text, tone })
  window.setTimeout(() => {
    const i = state.toasts.findIndex((t) => t.id === id)
    if (i >= 0) state.toasts.splice(i, 1)
  }, 3600)
}

// ---------------- 派生只读计算 ----------------

export const selectedGroup = computed<LightGroup | null>(() => {
  const id = state.selectedGroupId
  if (!id) return null
  return state.show.groups.find((g) => g.id === id) ?? null
})

/** 当前单灯草稿的试算报告（草稿为空或分区失效时为 null） */
export const draftReport = computed(() => {
  const d = state.draft
  if (!d) return null
  const zone = state.zones.find((z) => z.id === d.zoneId)
  if (!zone) return null
  return evaluateDraft(zone, d, state.specs, state.show.groups, d.groupId)
})

/** 草稿相对已提交值是否有改动 */
export const draftDirty = computed(() => {
  const d = state.draft
  const g = selectedGroup.value
  if (!d || !g) return false
  return d.zoneId !== g.zoneId || d.start !== g.start || d.specId !== g.specId
})

export const diffReport = computed(() => diffVersions(state.rehearsal, state.show, state.specs))

export const wiringRows = computed(() => buildWiringRows(state.show, state.zones, state.specs))

/** 已提交清单的内部撞号体检（正常流程下应为 0） */
export const committedConflicts = computed(() =>
  detectCommittedConflicts(state.show.groups, state.specs),
)

export const lockedCount = computed(() => state.show.groups.filter((g) => g.locked).length)

export const selectedCount = computed(() => state.selection.length)

export const batchApplicableCount = computed(() => {
  if (!state.batch) return 0
  return state.batch.selectedIds.filter((id) => {
    const p = state.batch!.proposals[id]
    return p && p.apply && proposalApplicable(p)
  }).length
})

// ---------------- 视图 / 提示 ----------------

function setView(view: ViewId): void {
  state.view = view
}

function dismissHint(): void {
  state.hintVisible = false
}

// ---------------- 单灯选择与试算（需求 1、2） ----------------

function initDraft(g: LightGroup): GroupDraft {
  return { groupId: g.id, zoneId: g.zoneId, start: g.start, specId: g.specId }
}

/** 选中灯组（行点击 / 号码反查），同时载入一份可编辑草稿 */
function selectGroup(id: string | null): void {
  if (id === null) {
    state.selectedGroupId = null
    state.draft = null
    return
  }
  const g = state.show.groups.find((x) => x.id === id)
  if (!g) return
  if (state.draft && state.draft.groupId !== id && draftDirty.value) {
    notify('已放弃上一个灯组未提交的试算', 'info')
  }
  state.selectedGroupId = id
  state.draft = initDraft(g)
}

function beginDraft(): void {
  const g = selectedGroup.value
  if (g) state.draft = initDraft(g)
}

function updateDraft(patch: Partial<GroupDraft>): void {
  if (!state.draft) return
  Object.assign(state.draft, patch)
}

function cancelDraft(): void {
  // 取消 = 把草稿缓冲重置回该灯组的已提交值，表单仍保留
  const g = selectedGroup.value
  state.draft = g ? initDraft(g) : null
}

/** 号码反查表单字段编辑（不触发查询） */
function setLookupField(patch: { zoneId?: string; number?: number | '' }): void {
  if (patch.zoneId !== undefined) state.lookupZoneId = patch.zoneId
  if (patch.number !== undefined) state.lookupNumber = patch.number
}

/** 提交单灯试算；报告不合法时拒绝写入 */
function commitDraft(): boolean {
  const d = state.draft
  const report = draftReport.value
  if (!d || !report) return false
  if (!draftDirty.value) {
    state.draft = null
    return true
  }
  if (!report.valid) {
    notify('试算仍有越界或撞号，不能提交，请先调整', 'warn')
    return false
  }
  const g = state.show.groups.find((x) => x.id === d.groupId)
  if (!g) return false
  if (g.locked) {
    notify('该灯组已锁定，请先解锁再修改位置', 'warn')
    return false
  }
  const changes: string[] = []
  if (d.zoneId !== g.zoneId) changes.push(`分区 → ${state.zones.find((z) => z.id === d.zoneId)?.name ?? d.zoneId}`)
  if (d.start !== g.start) changes.push(`起始 ${g.start} → ${d.start}`)
  if (d.specId !== g.specId) changes.push(`规格 → ${state.specs.find((s) => s.id === d.specId)?.name ?? d.specId}`)
  g.zoneId = d.zoneId
  g.start = d.start
  g.specId = d.specId
  // 提交后把草稿缓冲重置为最新已提交值：表单保留、回到「无改动」态
  state.draft = initDraft(g)
  notify(`已提交「${g.name}」：${changes.join('，') || '无变化'}`, 'ok')
  return true
}

function toggleLock(id: string): void {
  const g = state.show.groups.find((x) => x.id === id)
  if (!g) return
  if (state.draft?.groupId === id && draftDirty.value) {
    notify('该灯组有未提交的试算，请先提交或取消，再切换锁定', 'warn')
    return
  }
  g.locked = !g.locked
  notify(g.locked ? `「${g.name}」已锁定，批量试排将跳过它` : `「${g.name}」已解锁`, g.locked ? 'info' : 'ok')
}

/** 号码反查（点击号码格 / 查询框） */
function locateNumber(zoneId: string, number: number | ''): void {
  state.lookupZoneId = zoneId
  state.lookupNumber = number
  if (number === '' || !Number.isInteger(number)) {
    state.lookupResultId = null
    return
  }
  const occupant = findOccupant(state.show.groups, state.specs, zoneId, number)
  if (occupant) {
    state.lookupResultId = occupant.id
    selectGroup(occupant.id)
    notify(`${state.zones.find((z) => z.id === zoneId)?.name ?? ''} ${number} 号 → 「${occupant.name}」`, 'info')
  } else {
    state.lookupResultId = null
    state.selectedGroupId = null
    state.draft = null
    notify(`${state.zones.find((z) => z.id === zoneId)?.name ?? ''} ${number} 号当前为空号`, 'info')
  }
}

// ---------------- 批量选择与试排（需求 3） ----------------

function toggleSelect(id: string): void {
  const i = state.selection.indexOf(id)
  if (i >= 0) state.selection.splice(i, 1)
  else state.selection.push(id)
}

function isSelected(id: string): boolean {
  return state.selection.includes(id)
}

function selectZone(zoneId: string, checked: boolean): void {
  const ids = state.show.groups.filter((g) => g.zoneId === zoneId).map((g) => g.id)
  if (checked) {
    for (const id of ids) if (!state.selection.includes(id)) state.selection.push(id)
  } else {
    state.selection = state.selection.filter((id) => !ids.includes(id))
  }
}

function selectAll(): void {
  state.selection = state.show.groups.map((g) => g.id)
}

function clearSelection(): void {
  state.selection = []
}

function loadDemoBatch(): void {
  // 演示预设刻意统一试到较小的追光区：立即呈现「排得下 / 排不下(带原因) / 已锁定」三种结果；
  // 用户在抽屉里切回「保持各灯组原分区」再试排，可看到智能补缺全部排下的对照。
  state.selection = [...DEMO_BATCH_IDS]
  state.batchOptions = { targetZoneId: 'z-follow', order: 'width-desc' }
  runBatch()
  state.view = 'board'
}

function runBatch(): void {
  if (state.selection.length === 0) {
    notify('请先在表中勾选一批灯组，再进行批量试排', 'warn')
    return
  }
  state.batch = planBatch(state.show.groups, state.zones, state.specs, state.selection, { ...state.batchOptions })
  state.batchDrawerOpen = true
  // 结果汇总由抽屉内的计数胶囊与卡片承担，不再弹 Toast 遮挡抽屉选项
}

function setBatchOptions(patch: Partial<PlanOptions>): void {
  Object.assign(state.batchOptions, patch)
  if (state.batch) runBatch()
}

function closeBatch(): void {
  state.batchDrawerOpen = false
  state.batch = null
}

function setProposalStart(pid: string, raw: number): void {
  const session = state.batch
  const p = session?.proposals[pid]
  if (!session || !p) return
  p.start = Number.isFinite(raw) ? raw : 0
  p.manualIssues = revalidateProposal(session, pid, state.show.groups, state.zones, state.specs) ?? undefined
  if (p.manualIssues && !p.manualIssues.valid) p.apply = false
}

function toggleProposalApply(pid: string): void {
  const p = state.batch?.proposals[pid]
  if (!p || !proposalApplicable(p)) return
  p.apply = !p.apply
}

/** 只应用勾选且仍合法的提案；其余保留原位 */
function commitBatch(): void {
  const session = state.batch
  if (!session) return
  const applied: string[] = []
  const kept: string[] = []
  for (const id of session.selectedIds) {
    const p = session.proposals[id]
    if (p && p.apply && proposalApplicable(p)) {
      const g = state.show.groups.find((x) => x.id === id)
      if (g && !g.locked) {
        g.zoneId = p.zoneId
        g.start = p.start
        applied.push(g.name)
        continue
      }
    }
    kept.push(id)
  }
  state.batch = null
  state.batchDrawerOpen = false
  state.selection = []
  if (applied.length > 0) {
    notify(`已应用 ${applied.length} 项批量改动：${applied.slice(0, 3).join('、')}${applied.length > 3 ? ` 等` : ''}；其余 ${kept.length} 组保留原位`, 'ok')
  } else {
    notify('没有勾选可应用的改动，全部灯组保留原位', 'info')
  }
}

// ---------------- 对照视图（需求 4） ----------------

function setCompareFilter(filter: string): void {
  state.compareFilter = filter
}

function highlightPair(id: string | null): void {
  state.compareHighlightId = id
}

// ---------------- 本地保存 / 导出 / 重置（需求 5） ----------------

function saveNow(): void {
  const res = saveShowToLocal(state.show.groups)
  if (res.ok) {
    state.savedAt = res.savedAt
    notify('演出版安排已保存到浏览器本地', 'ok')
  } else {
    notify(`本地保存失败：${res.error}`, 'err')
  }
}

function resetToSeed(): void {
  clearLocalShow()
  state.show = cloneSeedShow()
  state.rehearsal = structuredClone(SEED_REHEARSAL)
  state.draft = null
  state.selectedGroupId = null
  state.selection = []
  state.batch = null
  state.batchDrawerOpen = false
  state.savedAt = null
  state.restoredFromLocal = false
  state.hintVisible = true
  notify('已恢复内置示例数据（含填满段、锁定组与加宽例子）', 'ok')
}

function exportCsv(): void {
  const rows = buildWiringRows(state.show, state.zones, state.specs)
  const csv = buildWiringCsv(rows, state.show.label)
  downloadText(`接线表-演出版-${timestampSlug()}.csv`, csv)
  notify(`已导出按分区排序的接线表 CSV（${rows.length} 个灯组）`, 'ok')
}

function printWiring(): void {
  state.view = 'sheet'
  window.setTimeout(() => window.print(), 120)
}

export const store = {
  state,
  // actions
  setView,
  dismissHint,
  selectGroup,
  beginDraft,
  updateDraft,
  cancelDraft,
  setLookupField,
  commitDraft,
  toggleLock,
  locateNumber,
  toggleSelect,
  isSelected,
  selectZone,
  selectAll,
  clearSelection,
  loadDemoBatch,
  runBatch,
  setBatchOptions,
  closeBatch,
  setProposalStart,
  toggleProposalApply,
  commitBatch,
  setCompareFilter,
  highlightPair,
  saveNow,
  resetToSeed,
  exportCsv,
  printWiring,
  notify,
}

export type Store = typeof store

// 全局工作区：两份计划槽位 A/B、视图、对照对齐、撤销重做、本地草稿。
// 所有会改变计划数据的操作都走 commit()，自动进入历史栈，保证「撤回后两份计划
// 的原数据和锚点都对得上」（快照包含 A、B 两份计划与对齐方式）。

import { reactive, computed, watch } from 'vue'
import type { AlignmentMode, Plan, Segment, SegmentKind } from './types'
import { exampleByKind, exampleConflict, exampleCrossMidnight, type ExampleKind } from './data/examples'
import { compilePlan } from './engine/schedule'
import { uid } from './lib/clock'
import { cloneJson } from './lib/clone'

const WORKSPACE_KEY = 'kiln-sim-workspace-v1'
const DRAFTS_KEY = 'kiln-sim-drafts-v1'
const THEME_KEY = 'kiln-sim-theme-v1'
const HISTORY_LIMIT = 80

export type ViewName = 'edit' | 'compare' | 'export'

export interface DraftRecord {
  id: string
  name: string
  savedAt: number
  plan: Plan
}

interface Snapshot {
  plans: Plan[]
  alignment: AlignmentMode
}

interface LastChange {
  label: string
  planId: string
  segmentId?: string
  prevPlan: Plan
  at: number
}

interface ToastState {
  id: number
  text: string
  actionLabel?: string
  action?: () => void
}

function freshWorkspace(): Snapshot {
  return {
    plans: [exampleCrossMidnight(), exampleConflict()],
    alignment: 'start',
  }
}

function loadWorkspace(): Snapshot {
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY)
    if (!raw) return freshWorkspace()
    const data = JSON.parse(raw) as Snapshot
    if (!Array.isArray(data.plans) || data.plans.length !== 2) return freshWorkspace()
    if (!data.plans.every((p) => p && Array.isArray(p.segments))) return freshWorkspace()
    return { plans: data.plans, alignment: data.alignment === 'cooling' ? 'cooling' : 'start' }
  } catch {
    return freshWorkspace()
  }
}

function loadDrafts(): DraftRecord[] {
  try {
    const raw = localStorage.getItem(DRAFTS_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw) as DraftRecord[]
    return Array.isArray(arr) ? arr.filter((d) => d?.plan?.segments) : []
  } catch {
    return []
  }
}

const initial = loadWorkspace()

export const ui = reactive({
  view: 'edit' as ViewName,
  editPlanId: 'A' as 'A' | 'B',
  selectedId: null as string | null,
  hoverId: null as string | null,
  /** 跨视图「从曲线跳到问题行」的请求序号，变化即触发定位 */
  focusNonce: 0,
  focusPlanId: null as 'A' | 'B' | null,
  focusSegmentId: null as string | null,
  /** 删除衔接对话框目标（在编辑视图内） */
  deleteDialog: null as { planId: 'A' | 'B'; index: number } | null,
  /** 插入保温对话框目标 */
  insertDialog: null as { planId: 'A' | 'B'; segmentId: string } | null,
  draftsOpen: false,
  exampleMenuOpen: false,
  theme: (localStorage.getItem(THEME_KEY) as 'light' | 'dark' | null) ?? 'light',
  toast: null as ToastState | null,
})

export const state = reactive({
  plans: initial.plans as Plan[],
  alignment: initial.alignment as AlignmentMode,
  cursorU: null as number | null,
  past: [] as Snapshot[],
  future: [] as Snapshot[],
  lastChange: null as LastChange | null,
  drafts: loadDrafts() as DraftRecord[],
})

export const canUndo = computed(() => state.past.length > 0)
export const canRedo = computed(() => state.future.length > 0)

export function getPlan(id: 'A' | 'B'): Plan {
  return state.plans.find((p) => p.id === id) ?? state.plans[0]
}

export function compiledOf(id: 'A' | 'B') {
  return compilePlan(getPlan(id))
}

let toastTimer: ReturnType<typeof setTimeout> | null = null
export function showToast(text: string, actionLabel?: string, action?: () => void) {
  ui.toast = { id: Date.now(), text, actionLabel, action }
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    ui.toast = null
  }, 4200)
}

function snapshot(): Snapshot {
  return { plans: cloneJson(state.plans), alignment: state.alignment }
}

function restore(s: Snapshot) {
  state.plans = cloneJson(s.plans)
  state.alignment = s.alignment
}

/**
 * 提交一次计划变更。mutator 直接修改 state.plans（响应式），
 * 但历史里保存的是变更前深拷贝快照。
 */
export function commit(
  label: string,
  mutator: (plans: Plan[]) => void,
  meta: { planId?: 'A' | 'B'; segmentId?: string } = {},
) {
  const before = snapshot()
  const planId = meta.planId ?? ui.editPlanId
  const prevPlan = cloneJson(before.plans.find((p) => p.id === planId) ?? before.plans[0])
  state.past.push(before)
  if (state.past.length > HISTORY_LIMIT) state.past.shift()
  state.future = []
  mutator(state.plans)
  state.lastChange = { label, planId, segmentId: meta.segmentId, prevPlan, at: Date.now() }
}

export function undo() {
  const prev = state.past.pop()
  if (!prev) return
  state.future.push(snapshot())
  restore(prev)
  state.lastChange = null
  showToast('已撤销：两份计划的数据与锚点已恢复')
}

export function redo() {
  const next = state.future.pop()
  if (!next) return
  state.past.push(snapshot())
  restore(next)
  state.lastChange = null
  showToast('已重做')
}

// ---------- 视图与定位 ----------

export function setView(v: ViewName) {
  ui.view = v
  ui.exampleMenuOpen = false
}

/** 从任意曲线/问题行发起「跳到编辑表问题行」。 */
export function jumpToProblem(planId: 'A' | 'B', segmentId: string) {
  ui.editPlanId = planId
  ui.focusPlanId = planId
  ui.focusSegmentId = segmentId
  ui.selectedId = segmentId
  ui.focusNonce++
  ui.view = 'edit'
  ui.draftsOpen = false
}

export function selectSegment(planId: 'A' | 'B', segmentId: string | null) {
  ui.editPlanId = planId
  ui.selectedId = segmentId
}

// ---------- 段编辑动作 ----------

export function updateSegment(
  planId: 'A' | 'B',
  segmentId: string,
  patch: Partial<Segment>,
  label = '修改段参数',
) {
  commit(
    label,
    (plans) => {
      const p = plans.find((x) => x.id === planId)
      const s = p?.segments.find((x) => x.id === segmentId)
      if (s) Object.assign(s, patch)
    },
    { planId, segmentId },
  )
}

export function changeSegmentKind(planId: 'A' | 'B', segmentId: string, kind: SegmentKind) {
  commit(
    `把第 ${getPlan(planId).segments.findIndex((s) => s.id === segmentId) + 1} 段改为${
      kind === 'heat' ? '升温' : kind === 'hold' ? '保温' : '降温'
    }`,
    (plans) => {
      const p = plans.find((x) => x.id === planId)
      const s = p?.segments.find((x) => x.id === segmentId)
      if (!p || !s) return
      // 用当前编译结果取入口温度，切换保温时让设定温度正好接在该温度上。
      const cs = compilePlan(p).segments.find((c) => c.seg.id === segmentId)
      const tempIn = cs?.tempIn ?? p.startTemp
      s.kind = kind
      if (kind === 'hold') {
        s.timingMode = 'duration'
        if (!s.minutes || s.minutes <= 0) s.minutes = 20
        s.targetTemp = Math.round(tempIn * 10) / 10
        s.rate = 0
      } else if (kind === 'heat' || kind === 'cool') {
        // 切到升降时若原来是保温（口径只有时长），保留时长口径；方向交给终点值。
        if (s.timingMode === 'rate' && (!s.rate || s.rate <= 0)) s.rate = kind === 'heat' ? 2 : 2
      }
    },
    { planId, segmentId },
  )
}

export function removeSegment(planId: 'A' | 'B', index: number) {
  const p = getPlan(planId)
  const seg = p.segments[index]
  if (!seg) return
  commit(`删除第 ${index + 1} 段（${seg.label || '未命名'}）`, (plans) => {
    const target = plans.find((x) => x.id === planId)
    target?.segments.splice(index, 1)
  }, { planId, segmentId: seg.id })
  if (ui.selectedId === seg.id) ui.selectedId = null
}

/** 应用删除衔接对话框里选中的候选方案（candidate.plan 已含变换后的段表）。 */
export function applyReconnectCandidate(
  planId: 'A' | 'B',
  candidatePlan: Plan,
  candidateTitle: string,
  survivingSegmentId: string,
  removedIndex: number,
) {
  commit(
    `删除第 ${removedIndex + 1} 段 · 采用「${candidateTitle}」`,
    (plans) => {
      const target = plans.find((x) => x.id === planId)
      if (target) target.segments = cloneJson(candidatePlan.segments)
    },
    { planId, segmentId: survivingSegmentId },
  )
  ui.deleteDialog = null
  ui.selectedId = survivingSegmentId
}

/** 应用「在段中间插入保温」的拆分结果。 */
export function applyInsert(planId: 'A' | 'B', newPlan: Plan, originalSegmentId: string) {
  commit('在一段中间插入保温并拆分', (plans) => {
    const target = plans.find((x) => x.id === planId)
    if (target) target.segments = cloneJson(newPlan.segments)
  }, { planId, segmentId: originalSegmentId })
  ui.insertDialog = null
  ui.selectedId = originalSegmentId
}

/** 在某段之后追加一个新段（默认接上当前终点）。 */
export function appendSegmentAfter(planId: 'A' | 'B', afterIndex: number) {
  const p = getPlan(planId)
  const compiled = compilePlan(p)
  const afterCs = compiled.segments[afterIndex]
  const temp = afterCs?.tempOut ?? p.startTemp
  const seg: Segment = {
    id: uid('seg'),
    label: '新保温段',
    kind: 'hold',
    targetTemp: Math.round(temp),
    timingMode: 'duration',
    minutes: 20,
    rate: 0,
    anchorMode: 'relative',
    clockMin: 0,
  }
  commit(`在第 ${afterIndex + 1} 段后追加保温段`, (plans) => {
    const target = plans.find((x) => x.id === planId)
    target?.segments.splice(afterIndex + 1, 0, seg)
  }, { planId, segmentId: seg.id })
  ui.selectedId = seg.id
}

// ---------- 示例与草稿 ----------

export function loadExample(slotId: 'A' | 'B', kind: ExampleKind) {
  const fresh = exampleByKind(kind)
  fresh.id = slotId
  commit(`把计划 ${slotId} 重置为${kind === 'cross' ? '跨午夜示例' : '钟面冲突示例'}`, (plans) => {
    const i = plans.findIndex((p) => p.id === slotId)
    if (i >= 0) plans[i] = cloneJson(fresh)
  }, { planId: slotId })
  ui.editPlanId = slotId
  ui.selectedId = null
  showToast(`已载入示例到计划 ${slotId}，可用撤销恢复`)
}

export function loadBothExamples() {
  commit('重置为两份内置示例', (plans) => {
    plans[0] = { ...exampleCrossMidnight(), id: 'A' }
    plans[1] = { ...exampleConflict(), id: 'B' }
  })
  ui.editPlanId = 'A'
  ui.selectedId = null
  ui.view = 'edit'
  showToast('已恢复两份示例：A 跨午夜 / B 固定时刻冲突')
}

export function saveDraft(planId: 'A' | 'B'): DraftRecord {
  const p = cloneJson(getPlan(planId))
  const rec: DraftRecord = { id: uid('draft'), name: `${p.name}（${new Date().toLocaleString('zh-CN', { hour12: false })}）`, savedAt: Date.now(), plan: p }
  state.drafts.unshift(rec)
  persistDrafts()
  showToast(`已把计划 ${planId} 存为本地草稿（含冲突也会保留）`, '打开草稿箱', () => {
    ui.draftsOpen = true
  })
  return rec
}

export function loadDraft(draftId: string, slotId: 'A' | 'B') {
  const d = state.drafts.find((x) => x.id === draftId)
  if (!d) return
  const plan = cloneJson(d.plan)
  plan.id = slotId
  commit(`载入草稿「${d.name}」到计划 ${slotId}`, (plans) => {
    const i = plans.findIndex((p) => p.id === slotId)
    if (i >= 0) plans[i] = plan
  }, { planId: slotId })
  ui.draftsOpen = false
  ui.editPlanId = slotId
  ui.selectedId = null
  showToast(`草稿已载入计划 ${slotId}`)
}

export function deleteDraft(draftId: string) {
  state.drafts = state.drafts.filter((d) => d.id !== draftId)
  persistDrafts()
}

function persistDrafts() {
  try {
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(state.drafts))
  } catch {
    /* 存储不可用时静默：草稿仅在本次会话有效 */
  }
}

let workspaceTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => [state.plans, state.alignment],
  () => {
    if (workspaceTimer) clearTimeout(workspaceTimer)
    workspaceTimer = setTimeout(() => {
      try {
        localStorage.setItem(WORKSPACE_KEY, JSON.stringify({ plans: state.plans, alignment: state.alignment }))
      } catch {
        /* ignore */
      }
    }, 300)
  },
  { deep: true },
)

watch(
  () => ui.theme,
  (t) => {
    document.documentElement.dataset.theme = t
    try {
      localStorage.setItem(THEME_KEY, t)
    } catch {
      /* ignore */
    }
  },
  { immediate: true },
)

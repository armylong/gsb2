// 全局应用状态（单例 reactive store）。
// 三个号型的数据互相独立；所有修正只改当前号型的坐标，不动练习原始基线。
import { reactive } from 'vue'
import { EXERCISES } from './pattern/catalog'
import { buildScenarioDataset } from './pattern/scenarios'
import type {
  FocusRequest,
  HistoryEntry,
  PairingDef,
  PieceId,
  PointPatch,
  Pt,
  ScenarioId,
  SizeData,
  SizeId,
  Thresholds,
  TrialState,
} from './pattern/types'

export type RightTab = 'check' | 'points' | 'trial' | 'diff'

export const DEFAULT_THRESHOLDS: Thresholds = {
  lengthTol: 0.3,
  notchTol: 0.8,
  gatherMin: 0.6,
  gatherMax: 2.2,
}

interface StoreState {
  scenario: ScenarioId
  dataset: Record<SizeId, SizeData>
  activeSize: SizeId
  visibleSizes: Record<SizeId, boolean>
  visiblePieces: Record<PieceId, boolean>
  editEnabled: boolean
  showPointLabels: boolean
  showAllPointLabels: boolean
  showNotchLabels: boolean
  showDiffHighlight: boolean
  selectedPairId: string
  rightTab: RightTab
  thresholds: Thresholds
  trial: TrialState
  focus: FocusRequest | null
  selectedPoint: { size: SizeId; pointId: string } | null
  historyPast: HistoryEntry[]
  historyFuture: HistoryEntry[]
  toast: { id: number; text: string } | null
}

const initialDataset = buildScenarioDataset('sew')

export const store = reactive<StoreState>({
  scenario: 'sew',
  dataset: initialDataset,
  activeSize: 'base',
  visibleSizes: { base: true, L: true, XL: true },
  visiblePieces: { front: true, back: true, sleeve: true },
  editEnabled: true,
  showPointLabels: true,
  showAllPointLabels: false,
  showNotchLabels: true,
  showDiffHighlight: true,
  selectedPairId: 'shoulder',
  rightTab: 'check',
  thresholds: { ...DEFAULT_THRESHOLDS },
  trial: { from: 'base', to: 'L', dim: 'bust', value: 98, enabled: false },
  focus: null,
  selectedPoint: null,
  historyPast: [],
  historyFuture: [],
  toast: null,
})

let focusNonce = 0
let toastTimer: ReturnType<typeof setTimeout> | null = null

export function showToast(text: string): void {
  store.toast = { id: Date.now(), text }
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    store.toast = null
  }, 2800)
}

// ---------------------------------------------------------------------------
// 练习场景装载
// ---------------------------------------------------------------------------
export function loadScenario(id: ScenarioId, options?: { locate?: boolean }): void {
  store.scenario = id
  store.dataset = buildScenarioDataset(id)
  store.historyPast = []
  store.historyFuture = []
  store.selectedPoint = null
  store.focus = null
  const ex = EXERCISES.find((e) => e.id === id)
  store.selectedPairId = ex?.pairingId ?? 'shoulder'
  store.rightTab = 'check'
  if (options?.locate && ex?.focusKey) {
    requestLocate(ex.pairingId, ex.focusKey, 'locate')
  }
  showToast(`已载入练习${ex?.index ?? ''}：${ex?.name ?? id}（三个号型数据已重新生成）`)
}

/** 面板/练习触发：选中配对并请求画布镜头定位到某缺口（两块裁片同时高亮） */
export function requestLocate(pairId: string, notchKey: string, source: FocusRequest['source'] = 'locate'): void {
  store.selectedPairId = pairId
  store.rightTab = 'check'
  store.focus = { pairId, notchKey, nonce: ++focusNonce, source }
}

export function clearFocus(): void {
  store.focus = null
}

/** 在画布上直接点某个缺口：选中所属配对并高亮该缺口（不移动镜头） */
export function focusCanvasNotch(pairId: string, notchKey: string): void {
  store.selectedPairId = pairId
  store.rightTab = 'check'
  store.focus = { pairId, notchKey, nonce: ++focusNonce, source: 'click' }
}

export function selectPair(pairId: string): void {
  store.selectedPairId = pairId
  // 切换配对时清掉上一个缺口的脉冲定位（表格行选择不强制镜头移动）
  if (store.focus && store.focus.pairId !== pairId) store.focus = null
}

// ---------------------------------------------------------------------------
// 号型 / 裁片 / 显示开关
// ---------------------------------------------------------------------------
export function setActiveSize(id: SizeId): void {
  store.activeSize = id
  if (store.selectedPoint && store.selectedPoint.size !== id) store.selectedPoint = null
}

export function toggleSizeVisible(id: SizeId): void {
  store.visibleSizes[id] = !store.visibleSizes[id]
}

export function togglePieceVisible(id: PieceId): void {
  store.visiblePieces[id] = !store.visiblePieces[id]
}

export function showOnlyPiece(id: PieceId): void {
  const all = store.visiblePieces
  const allOn = (Object.keys(all) as PieceId[]).every((k) => all[k])
  if (allOn) {
    // 从「全部」进入单块：只留选中块
    for (const k of Object.keys(all) as PieceId[]) all[k] = k === id
  } else {
    // 已经是筛选态：恢复全部
    for (const k of Object.keys(all) as PieceId[]) all[k] = true
  }
}

export function selectPoint(size: SizeId, pointId: string | null): void {
  store.selectedPoint = pointId ? { size, pointId } : null
}

// ---------------------------------------------------------------------------
// 定位点修正 + 撤销/重做
// ---------------------------------------------------------------------------
function pushHistory(entry: HistoryEntry): void {
  if (entry.patches.length === 0) return
  store.historyPast.push(entry)
  store.historyFuture = []
  // 控制栈长，避免长时间使用后膨胀
  if (store.historyPast.length > 100) store.historyPast.shift()
}

/** 拖拽结束时提交一次点移动（before 为拖拽开始前的坐标） */
export function commitPointDrag(size: SizeId, pointId: string, before: Pt): void {
  const after = store.dataset[size].points[pointId]
  if (Math.hypot(after.x - before.x, after.y - before.y) < 0.01) return
  const patch: PointPatch = { size, pointId, before: { ...before }, after: { ...after } }
  pushHistory({ label: `移动 ${pointId}`, patches: [patch] })
}

/** 数字输入框直接改坐标（每次有效提交一条历史） */
export function setPointCoord(size: SizeId, pointId: string, axis: 'x' | 'y', value: number): void {
  const data = store.dataset[size]
  const cur = data.points[pointId]
  if (!Number.isFinite(value)) return
  const next = Math.round(value * 100) / 100
  if (cur[axis] === next) return
  const before = { ...cur }
  cur[axis] = next
  const after = { ...cur }
  pushHistory({ label: `修改定位点 ${pointId} ${axis.toUpperCase()}`, patches: [{ size, pointId, before, after }] })
}

/** 键盘方向键微调（每次按键一条历史，Shift 为 1cm 步长） */
export function nudgeSelectedPoint(dx: number, dy: number): void {
  const sel = store.selectedPoint
  if (!sel) return
  const data = store.dataset[sel.size]
  const cur = data.points[sel.pointId]
  const before = { ...cur }
  cur.x = Math.round((cur.x + dx) * 100) / 100
  cur.y = Math.round((cur.y + dy) * 100) / 100
  const after = { ...cur }
  pushHistory({ label: `微调 ${sel.pointId}`, patches: [{ size: sel.size, pointId: sel.pointId, before, after }] })
}

/** 还原某个号型到练习载入时的原始坐标（整条批量操作入历史） */
export function restoreSize(size: SizeId): void {
  const data = store.dataset[size]
  const patches: PointPatch[] = []
  for (const id of Object.keys(data.points)) {
    const from = data.points[id]
    const to = data.basePoints[id]
    if (Math.hypot(from.x - to.x, from.y - to.y) > 0.005) {
      patches.push({ size, pointId: id, before: { ...from }, after: { ...to } })
    }
  }
  if (patches.length === 0) {
    showToast('该号型没有改过的定位点')
    return
  }
  for (const p of patches) {
    data.points[p.pointId] = { ...p.after }
  }
  pushHistory({ label: `还原 ${data.label} 全部定位点`, patches })
  showToast(`已还原${data.label}的 ${patches.length} 个定位点（可撤销）`)
}

/** 还原单个定位点（改动对照面板用） */
export function restorePoint(size: SizeId, pointId: string): void {
  const data = store.dataset[size]
  const before = { ...data.points[pointId] }
  const after = { ...data.basePoints[pointId] }
  if (Math.hypot(before.x - after.x, before.y - after.y) < 0.005) return
  data.points[pointId] = { ...after }
  pushHistory({ label: `还原 ${pointId}`, patches: [{ size, pointId, before, after }] })
}

function applyPatches(patches: PointPatch[], which: 'before' | 'after'): void {
  for (const p of patches) {
    store.dataset[p.size].points[p.pointId] = { ...p[which] }
  }
}

export function undo(): void {
  const entry = store.historyPast.pop()
  if (!entry) return
  applyPatches(entry.patches, 'before')
  store.historyFuture.push(entry)
  showToast(`已撤销：${entry.label}`)
}

export function redo(): void {
  const entry = store.historyFuture.pop()
  if (!entry) return
  applyPatches(entry.patches, 'after')
  store.historyPast.push(entry)
  showToast(`已重做：${entry.label}`)
}

// ---------------------------------------------------------------------------
// 阈值 / 试算
// ---------------------------------------------------------------------------
export function updateThreshold<K extends keyof Thresholds>(key: K, value: number): void {
  if (Number.isFinite(value)) store.thresholds[key] = value
}

export function resetThresholds(): void {
  store.thresholds = { ...DEFAULT_THRESHOLDS }
}

export function setTrial(patch: Partial<TrialState>): void {
  Object.assign(store.trial, patch)
}

/** 快捷演示：把收褶上限压到当前预留量之下，直观展示「超过了再报」 */
export function demoGatherOverLimit(pairing: PairingDef, extra: number): void {
  const next = Math.max(0.3, Math.round((extra - 0.3) * 10) / 10)
  store.thresholds.gatherMax = next
  store.rightTab = 'check'
  showToast(`已把收褶上限调到 ${next.toFixed(1)}cm，当前预留 ${extra.toFixed(2)}cm 超出上限 → 报警`)
}

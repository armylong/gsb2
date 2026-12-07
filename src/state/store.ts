// 全局应用状态与动作（Vue reactive 单例）。
// 关键：每次目标变化都递增 solveSeq；异步求解回写时只接受最新序号的结果，
// 快速连续改图时上一次判定不可能覆盖当前目标。
import { reactive, watch } from 'vue'
import {
  cloneHeights,
  cloneTargets,
  emptyHeights,
  emptyTargets,
  type Heights,
  type Targets,
  type ViewCellRef,
} from '../domain/types'
import { evaluateTargets, type SolveReport } from '../domain/solver'
import { projectViews } from '../domain/views'
import { PRESETS, getPreset } from '../domain/presets'
import {
  loadSavedTargets,
  loadWorkspace,
  makeSaveId,
  persistSavedTargets,
  saveWorkspace,
  type SavedTarget,
} from '../domain/storage'

export type Mode = 'build' | 'target'

export interface AppState {
  mode: Mode
  gridTool: 'probe' | 'edit'
  targets: Targets
  heights: Heights
  probe: ViewCellRef | null
  solve: SolveReport | null
  solving: boolean
  /** 当前正在查看的方案下标（null = 查看学生自己的试摆） */
  solutionIdx: number | null
  saves: SavedTarget[]
  saveName: string
  activePresetId: string | null
  lastSavedAt: number | null
  canUndo: boolean
  canRedo: boolean
  /** 求解节点数等调试信息不需要进 UI 持久化 */
}

const restored = loadWorkspace()
const initialPreset = PRESETS[2] // 首次打开默认展示“多解”案例，直接呼应题面
const initialTargets = restored ? restored.targets : cloneTargets(initialPreset.targets)
const initialHeights = restored ? restored.heights : cloneHeights(initialPreset.seedHeights)

export const state = reactive<AppState>({
  mode: restored?.mode ?? 'build',
  gridTool: restored?.gridTool ?? 'probe',
  targets: initialTargets,
  heights: initialHeights,
  probe: null,
  solve: null,
  solving: false,
  solutionIdx: null,
  saves: loadSavedTargets(),
  saveName: '',
  activePresetId: restored?.activePresetId ?? initialPreset.id,
  lastSavedAt: null,
  canUndo: false,
  canRedo: false,
})

// ---- 撤销/重做（只针对积木台高度） ----
const past: Heights[] = []
const future: Heights[] = []
const HISTORY_LIMIT = 80

function refreshHistoryFlags(): void {
  state.canUndo = past.length > 0
  state.canRedo = future.length > 0
}

function commitHeights(next: Heights, markCustom = true): void {
  past.push(cloneHeights(state.heights))
  if (past.length > HISTORY_LIMIT) past.shift()
  future.length = 0
  state.heights = next
  state.solutionIdx = null
  if (markCustom) state.activePresetId = null
  refreshHistoryFlags()
  schedulePersist()
}

export const actions = {
  setMode(mode: Mode): void {
    state.mode = mode
    if (mode === 'target') state.gridTool = 'edit'
    else state.gridTool = 'probe'
    schedulePersist()
  },
  setGridTool(tool: 'probe' | 'edit'): void {
    state.gridTool = tool
    schedulePersist()
  },

  // ---- 目标图编辑 ----
  toggleTargetCell(view: ViewCellRef['view'], r: number, c: number): void {
    state.targets[view][r][c] = !state.targets[view][r][c]
    state.activePresetId = null
    state.solutionIdx = null
    state.probe = { view, r, c }
    schedulePersist()
    requestSolve(false)
  },
  setTargetCell(view: ViewCellRef['view'], r: number, c: number, value: boolean): void {
    if (state.targets[view][r][c] === value) return
    state.targets[view][r][c] = value
    state.activePresetId = null
    state.solutionIdx = null
    schedulePersist()
    requestSolve(false)
  },
  clearTargets(): void {
    state.targets = emptyTargets()
    state.activePresetId = null
    state.solutionIdx = null
    schedulePersist()
    requestSolve(true)
  },
  /** 把当前积木台自动派生的三视图复制为目标（保证至少当前摆法可行） */
  useProjectionAsTarget(): void {
    state.targets = projectViews(state.heights)
    state.activePresetId = null
    state.solutionIdx = null
    schedulePersist()
    requestSolve(true)
  },

  // ---- 积木台编辑（高度模型天然禁止空中加块） ----
  addBlock(x: number, z: number, delta = 1): void {
    const cur = state.heights[x][z]
    const next = Math.max(0, Math.min(4, cur + delta))
    if (next === cur) return
    const h = cloneHeights(state.heights)
    h[x][z] = next
    commitHeights(h)
  },
  setHeight(x: number, z: number, value: number): void {
    const next = Math.max(0, Math.min(4, Math.round(value)))
    if (state.heights[x][z] === next) return
    const h = cloneHeights(state.heights)
    h[x][z] = next
    commitHeights(h)
  },
  clearHeights(): void {
    commitHeights(emptyHeights())
  },
  undo(): void {
    const prev = past.pop()
    if (!prev) return
    future.push(cloneHeights(state.heights))
    state.heights = prev
    state.solutionIdx = null
    refreshHistoryFlags()
    schedulePersist()
  },
  redo(): void {
    const next = future.pop()
    if (!next) return
    past.push(cloneHeights(state.heights))
    state.heights = next
    state.solutionIdx = null
    refreshHistoryFlags()
    schedulePersist()
  },

  // ---- 点格定位 ----
  setProbe(ref: ViewCellRef | null): void {
    if (ref && state.probe && ref.view === state.probe.view && ref.r === state.probe.r && ref.c === state.probe.c) {
      state.probe = null
      return
    }
    state.probe = ref
  },
  locateEvidenceCell(ref: ViewCellRef): void {
    state.probe = ref
  },

  // ---- 案例与存档 ----
  loadPreset(id: string): void {
    const preset = getPreset(id)
    if (!preset) return
    state.targets = cloneTargets(preset.targets)
    state.heights = cloneHeights(preset.seedHeights)
    state.activePresetId = preset.id
    state.mode = 'build'
    state.gridTool = 'probe'
    state.probe = null
    state.solutionIdx = null
    past.length = 0
    future.length = 0
    refreshHistoryFlags()
    schedulePersist()
    requestSolve(true)
  },
  saveNamedTarget(name?: string): void {
    const trimmed = (name ?? state.saveName).trim()
    const label = trimmed || `我的目标 ${new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`
    const record: SavedTarget = {
      id: makeSaveId(),
      name: label,
      createdAt: Date.now(),
      targets: cloneTargets(state.targets),
      heights: cloneHeights(state.heights),
    }
    state.saves = [record, ...state.saves]
    persistSavedTargets(state.saves)
    state.saveName = ''
  },
  loadNamedSave(id: string): void {
    const rec = state.saves.find((s) => s.id === id)
    if (!rec) return
    state.targets = cloneTargets(rec.targets)
    state.heights = cloneHeights(rec.heights)
    state.activePresetId = null
    state.solutionIdx = null
    state.probe = null
    past.length = 0
    future.length = 0
    refreshHistoryFlags()
    schedulePersist()
    requestSolve(true)
  },
  deleteNamedSave(id: string): void {
    state.saves = state.saves.filter((s) => s.id !== id)
    persistSavedTargets(state.saves)
  },

  // ---- 求解结果 / 方案查看 ----
  checkNow(): void {
    requestSolve(true)
  },
  viewSolution(idx: number | null): void {
    state.solutionIdx = idx
  },
  loadSolutionToTrial(idx: number): void {
    const sol = state.solve?.solutions[idx]
    if (!sol) return
    commitHeights(cloneHeights(sol))
    state.solutionIdx = null
  },

  persistNow(): void {
    const at = saveWorkspace({
      mode: state.mode,
      gridTool: state.gridTool,
      targets: cloneTargets(state.targets),
      heights: cloneHeights(state.heights),
      activePresetId: state.activePresetId,
    })
    if (at) state.lastSavedAt = at
  },
}

// ---- 求解序号与防抖：过期结果一律丢弃 ----
let solveSeq = 0
let debounceTimer: ReturnType<typeof setTimeout> | null = null
const SOLVE_DEBOUNCE_MS = 220

function runSolve(seq: number, snapshot: Targets): void {
  // 让调用方先完成状态更新；求解本身在 4x4 规模下是毫秒级，序号守卫保证不串台
  setTimeout(() => {
    if (seq !== solveSeq) return
    const report = evaluateTargets(snapshot)
    if (seq !== solveSeq) return
    state.solve = report
    state.solving = false
  }, 0)
}

function requestSolve(immediate: boolean): void {
  const seq = ++solveSeq
  state.solving = true
  const snapshot = cloneTargets(state.targets)
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (immediate) {
    runSolve(seq, snapshot)
  } else {
    debounceTimer = setTimeout(() => runSolve(seq, snapshot), SOLVE_DEBOUNCE_MS)
  }
}

// ---- 自动保存（深度监听，防抖） ----
let persistTimer: ReturnType<typeof setTimeout> | null = null
function schedulePersist(): void {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => actions.persistNow(), 350)
}

watch(
  () => [state.targets, state.heights, state.mode, state.gridTool, state.activePresetId] as const,
  () => schedulePersist(),
  { deep: true },
)

// 启动即按（可能恢复的）目标做一次判定，并把当前工作区写入本地（首次打开也落盘）
requestSolve(true)
actions.persistNow()

export { schedulePersist }

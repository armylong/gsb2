import { computed, reactive } from 'vue'
import type {
  Branch,
  ColorKey,
  PatternDef,
  ReorderResult,
  RuleId,
  Step,
  StepType,
} from './types'
import { GRID_PATTERN } from './domain/patternGrid'
import { FLOWER_PATTERN } from './domain/patternFlower'
import { frameAt, makeStepId, moveStep, simulate } from './domain/engine'

export const PATTERNS: PatternDef[] = [GRID_PATTERN, FLOWER_PATTERN]
const STORAGE_KEY = 'batik-classroom-v1'

function patternById(id: string): PatternDef {
  return PATTERNS.find((p) => p.id === id) ?? PATTERNS[0]
}

function makeBranch(id: string, name: string, patternId: string): Branch {
  const now = Date.now()
  return {
    id,
    name,
    patternId,
    ruleId: 'subtractive',
    steps: [],
    createdAt: now,
    updatedAt: now,
  }
}

function defaultState() {
  return {
    branches: {
      A: makeBranch('A', '分支 A', GRID_PATTERN.id),
      B: makeBranch('B', '分支 B', FLOWER_PATTERN.id),
    } as Record<string, Branch>,
    activeBranchId: 'A' as string,
  }
}

function load(): ReturnType<typeof defaultState> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaultState()
    const parsed = JSON.parse(raw) as {
      version: number
      branches: Record<string, Branch>
      activeBranchId: string
    }
    if (parsed.version !== 1 || !parsed.branches?.A || !parsed.branches?.B) {
      return defaultState()
    }
    // 容错：花样 / 方案 id 不认识时回退
    for (const b of Object.values(parsed.branches)) {
      if (!PATTERNS.some((p) => p.id === b.patternId)) b.patternId = PATTERNS[0].id
      if (!['subtractive', 'glaze', 'cover'].includes(b.ruleId)) b.ruleId = 'subtractive'
      b.steps = Array.isArray(b.steps) ? b.steps : []
    }
    return { branches: parsed.branches, activeBranchId: parsed.activeBranchId ?? 'A' }
  } catch {
    return defaultState()
  }
}

const state = reactive({
  ...load(),
  // —— 界面状态（不持久化）——
  selectedIds: [] as string[],
  previewStepIndex: null as number | null,
  lastReorder: null as ReorderResult | null,
})

export { state, frameAt }

function persist() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        branches: state.branches,
        activeBranchId: state.activeBranchId,
      }),
    )
  } catch {
    // 存储不可用时静默降级为内存态
  }
}

export const activeBranch = computed<Branch>(() => state.branches[state.activeBranchId])
export const activePattern = computed<PatternDef>(() => patternById(activeBranch.value.patternId))
export const frames = computed(() =>
  simulate(activePattern.value, activeBranch.value.ruleId, activeBranch.value.steps),
)

/** 当前画布显示的帧：预览某步时显示该步之后，否则显示最后一步 */
export const visibleFrame = computed(() => {
  const all = frames.value
  if (state.previewStepIndex === null) return all[all.length - 1]
  return all[state.previewStepIndex + 1] ?? all[all.length - 1]
})

export function isRegionVisible(regionId: string): boolean {
  return activePattern.value.regions.some((r) => r.id === regionId)
}

export function selectRegions(ids: string[], additive = false) {
  const valid = ids.filter(isRegionVisible)
  if (additive) {
    const set = new Set(state.selectedIds)
    for (const id of valid) {
      if (set.has(id)) set.delete(id)
      else set.add(id)
    }
    state.selectedIds = activePattern.value.regions.map((r) => r.id).filter((id) => set.has(id))
  } else {
    state.selectedIds = valid
  }
}

export function selectGroup(group: string, additive = false) {
  const ids = activePattern.value.regions.filter((r) => r.group === group).map((r) => r.id)
  selectRegions(ids, additive)
}

export function clearSelection() {
  state.selectedIds = []
}

export function switchBranch(id: string) {
  if (!state.branches[id]) return
  state.activeBranchId = id
  state.selectedIds = []
  state.previewStepIndex = null
  state.lastReorder = null
  persist()
}

export function switchPattern(patternId: string) {
  const b = activeBranch.value
  if (b.patternId === patternId) return
  b.patternId = patternId
  b.steps = []
  b.updatedAt = Date.now()
  state.selectedIds = []
  state.previewStepIndex = null
  state.lastReorder = null
  persist()
}

export function setRule(ruleId: RuleId) {
  activeBranch.value.ruleId = ruleId
  activeBranch.value.updatedAt = Date.now()
  persist()
}

export function addStep(type: StepType, payload: { regionIds?: string[]; dye?: ColorKey }) {
  const b = activeBranch.value
  const step: Step = {
    id: makeStepId(),
    index: b.steps.length,
    type,
    regionIds: payload.regionIds ? [...payload.regionIds] : [],
    dye: payload.dye,
  }
  b.steps.push(step)
  b.updatedAt = Date.now()
  state.previewStepIndex = null
  state.lastReorder = null
  persist()
}

export function removeStep(stepId: string) {
  const b = activeBranch.value
  b.steps = b.steps.filter((s) => s.id !== stepId)
  b.steps.forEach((s, i) => (s.index = i))
  b.updatedAt = Date.now()
  state.previewStepIndex = null
  state.lastReorder = null
  persist()
}

export function clearSteps() {
  const b = activeBranch.value
  b.steps = []
  b.updatedAt = Date.now()
  state.previewStepIndex = null
  state.lastReorder = null
  persist()
}

export function reorderStep(from: number, to: number) {
  const b = activeBranch.value
  const result = moveStep(activePattern.value, b.ruleId, b.steps, from, to)
  b.steps = result.steps
  b.updatedAt = Date.now()
  state.lastReorder = result
  state.previewStepIndex = null
  persist()
  return result
}

export function dismissReorderReport() {
  state.lastReorder = null
}

export function setPreview(stepIndex: number | null) {
  state.previewStepIndex = stepIndex
}

export function resetBranch() {
  const cur = activeBranch.value
  const fresh = makeBranch(cur.id, cur.name, cur.patternId)
  fresh.ruleId = cur.ruleId
  state.branches[cur.id] = fresh
  state.selectedIds = []
  state.previewStepIndex = null
  state.lastReorder = null
  persist()
}

export function useStore() {
  return {
    state,
    activeBranch,
    activePattern,
    frames,
    visibleFrame,
    selectRegions,
    selectGroup,
    clearSelection,
    switchBranch,
    switchPattern,
    setRule,
    addStep,
    removeStep,
    clearSteps,
    reorderStep,
    dismissReorderReport,
    setPreview,
    resetBranch,
  }
}

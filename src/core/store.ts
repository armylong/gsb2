// 全局应用状态与动作（Vue reactive 单例）。
// 关键不变量：state.expansion 只在配置通过校验时更新；
// 配置出错时保留上一次有效展开，页面上的展开条与走步器继续用它比对。

import { reactive } from 'vue'
import { expandScore } from './engine'
import { buildExercise, EXERCISES } from './presets'
import { validateScore } from './validation'
import type {
  Expansion,
  Issue,
  Mark,
  Measure,
  PickerSession,
} from './types'

export interface PickerRole {
  key: string
  label: string
  hint: string
}

export const REPEAT_ROLES: PickerRole[] = [
  { key: 'startId', label: '反复起点', hint: '点选反复段开始的小节（跳回的目标）' },
  { key: 'endId', label: '反复终点', hint: '点选走到这里就跳回起点的小节' },
]

export const VOLTA_ROLES: PickerRole[] = [
  { key: 'startId', label: '反复起点', hint: '点选反复跳回的起点小节（通常在两房之前）' },
  { key: 'firstStartId', label: '第一房起点', hint: '点选第一结尾（第一房）的第一个小节' },
  { key: 'firstEndId', label: '第一房结尾', hint: '点选第一房最后一个小节（反复点在它末尾）' },
  { key: 'secondStartId', label: '第二房起点', hint: '点选第二结尾（第二房）的第一个小节（须紧跟第一房）' },
  { key: 'secondEndId', label: '第二房结尾', hint: '点选第二房最后一个小节' },
]

export interface AppState {
  exerciseId: string
  exerciseName: string
  exerciseTagline: string
  measures: Measure[]
  marks: Mark[]
  issues: Issue[]
  /** 最近一次有效展开；配置非法时不被覆盖。 */
  expansion: Expansion | null
  /** 当前配置是否处于非法状态（展开条展示的是保留的上次结果）。 */
  configInvalid: boolean
  selectedMeasureId: string | null
  selectedMarkId: string | null
  /** 走步器当前位置（1-based，对应 expansion.steps 的 pos）。 */
  activePos: number
  picker: PickerSession | null
  printOpen: boolean
  autoplay: boolean
  /** 每次请求“在原谱中定位”时自增，供 ScoreStrip 监听滚动。 */
  focusNonce: number
  focusMeasureId: string | null
  /** 谱面卡片闪烁提示。 */
  flashMeasureId: string | null
}

export const state = reactive<AppState>({
  exerciseId: 'ex1',
  exerciseName: EXERCISES[0].name,
  exerciseTagline: EXERCISES[0].tagline,
  measures: [],
  marks: [],
  issues: [],
  expansion: null,
  configInvalid: false,
  selectedMeasureId: null,
  selectedMarkId: null,
  activePos: 1,
  picker: null,
  printOpen: false,
  autoplay: false,
  focusNonce: 0,
  focusMeasureId: null,
  flashMeasureId: null,
})

let idSeq = 0
export function uid(prefix: string): string {
  idSeq += 1
  return `${prefix}-${Date.now().toString(36)}-${idSeq}-${Math.random().toString(36).slice(2, 6)}`
}

function recompute(): void {
  const issues = validateScore(state.measures, state.marks)
  state.issues = issues
  const blocking = issues.filter((i) => i.severity === 'error')
  if (blocking.length === 0) {
    const expansion = expandScore(state.measures, state.marks)
    state.expansion = expansion
    state.configInvalid = false
    if (state.activePos > expansion.steps.length) state.activePos = expansion.steps.length
    if (state.activePos < 1) state.activePos = 1
  } else {
    // 保留 state.expansion（上次有效展开），只标记当前配置非法。
    state.configInvalid = true
    if (state.expansion) {
      state.activePos = Math.min(
        Math.max(1, state.activePos),
        state.expansion.steps.length,
      )
    }
  }
}

export function loadExercise(exerciseId: string): void {
  const ex = EXERCISES.find((e) => e.id === exerciseId) ?? EXERCISES[0]
  const data = buildExercise(ex.id)
  state.exerciseId = ex.id
  state.exerciseName = ex.name
  state.exerciseTagline = ex.tagline
  state.measures = data.measures
  state.marks = data.marks
  state.issues = []
  state.expansion = null
  state.configInvalid = false
  state.selectedMeasureId = null
  state.selectedMarkId = null
  state.activePos = 1
  state.picker = null
  state.autoplay = false
  recompute()
}

// —— 小节编辑 ——

export function nextMeasureLabel(): string {
  const nums = state.measures
    .map((m) => Number.parseInt(m.label, 10))
    .filter((n) => Number.isFinite(n))
  return String(nums.length > 0 ? Math.max(...nums) + 1 : state.measures.length + 1)
}

export function addMeasure(): void {
  const measure: Measure = { id: uid('m'), label: nextMeasureLabel() }
  state.measures.push(measure)
  recompute()
  focusMeasure(measure.id)
}

export function deleteMeasure(id: string): void {
  state.measures = state.measures.filter((m) => m.id !== id)
  if (state.selectedMeasureId === id) state.selectedMeasureId = null
  if (state.focusMeasureId === id) state.focusMeasureId = null
  recompute()
}

export function renameMeasure(id: string, label: string): void {
  const trimmed = label.trim()
  const m = state.measures.find((x) => x.id === id)
  if (!m) return
  if (trimmed.length === 0) return // 空编号不接受，输入框会恢复
  m.label = trimmed.slice(0, 6)
  // 展开结果里冗余保存了当时的编号文案，重命名后重算以保持各处一致；
  // id 引用不变，结构与位置不变，activePos 会被保留。
  recompute()
}

/** 把拖拽的小节移动到 targetId 的 before/after 位置；id 与记号引用不变。 */
export function reorderMeasure(dragId: string, targetId: string, where: 'before' | 'after'): void {
  if (dragId === targetId) return
  const from = state.measures.findIndex((m) => m.id === dragId)
  if (from < 0) return
  const [moved] = state.measures.splice(from, 1)
  let insertAt = state.measures.findIndex((m) => m.id === targetId)
  if (insertAt < 0) {
    state.measures.push(moved)
  } else {
    if (where === 'after') insertAt += 1
    state.measures.splice(insertAt, 0, moved)
  }
  recompute()
}

export function moveMeasureBy(id: string, dir: -1 | 1): void {
  const i = state.measures.findIndex((m) => m.id === id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= state.measures.length) return
  const [m] = state.measures.splice(i, 1)
  state.measures.splice(j, 0, m)
  recompute()
}

// —— 记号编辑 ——

export function updateMark(id: string, patch: Partial<Mark>): void {
  const i = state.marks.findIndex((m) => m.id === id)
  if (i < 0) return
  state.marks[i] = { ...state.marks[i], ...patch } as Mark
  recompute()
}

export function renameMark(id: string, name: string): void {
  const m = state.marks.find((x) => x.id === id)
  if (m) {
    m.name = name.slice(0, 20)
    // 走步器帧快照里保存了记号名，重算让其与谱面括号、记号行同步。
    recompute()
  }
}

export function deleteMark(id: string): void {
  state.marks = state.marks.filter((m) => m.id !== id)
  if (state.selectedMarkId === id) state.selectedMarkId = null
  recompute()
}

// —— 谱面点选建记号 ——

export function beginPicker(mode: 'repeat' | 'volta'): void {
  state.picker = { mode, step: 0, draft: {}, error: undefined }
  state.selectedMarkId = null
}

export function cancelPicker(): void {
  state.picker = null
}

function pickerRoles(p: PickerSession): PickerRole[] {
  return p.mode === 'repeat' ? REPEAT_ROLES : VOLTA_ROLES
}

/** 谱面卡片被点时：若处于点选模式则喂给向导，否则选中该小节。 */
export function handleCardClick(measureId: string): void {
  const p = state.picker
  if (!p) {
    selectMeasure(measureId)
    return
  }
  const roles = pickerRoles(p)
  const role = roles[p.step]
  if (!role) return
  const orderOf = (id: string | undefined): number =>
    id ? state.measures.findIndex((m) => m.id === id) : -1

  let error: string | undefined
  const midx = orderOf(measureId)
  const d = p.draft

  if (role.key === 'endId' && p.mode === 'repeat') {
    const s = orderOf(d.startId)
    if (midx < s) error = '终点小节排在起点之前，请改点起点右侧（含起点本身）的小节。'
  } else if (p.mode === 'volta') {
    if (role.key === 'firstStartId' && midx < orderOf(d.startId)) {
      error = '第一房起点不能早于反复起点，请改点更靠右的小节。'
    }
    if (role.key === 'firstEndId' && midx < orderOf(d.firstStartId)) {
      error = '第一房结尾不能早于第一房起点，请改点更靠右的小节。'
    }
    if (role.key === 'secondStartId' && midx <= orderOf(d.firstEndId)) {
      error = '第二房起点必须在第一房结尾之后（两房紧邻时就是紧挨着的下一小节）。'
    }
    if (role.key === 'secondEndId' && midx < orderOf(d.secondStartId)) {
      error = '第二房结尾不能早于第二房起点，请改点更靠右的小节。'
    }
  }

  if (error) {
    p.error = error
    return
  }

  p.draft[role.key] = measureId
  p.error = undefined
  p.step += 1

  if (p.step >= roles.length) {
    commitPicker(p)
  }
}

function commitPicker(p: PickerSession): void {
  const d = p.draft
  if (p.mode === 'repeat') {
    const count = state.marks.filter((m) => m.kind === 'repeat').length
    const mark: Mark = {
      id: uid('r'),
      kind: 'repeat',
      name: `简单反复 ${count + 1}`,
      startId: d.startId!,
      endId: d.endId!,
    }
    state.marks.push(mark)
    state.selectedMarkId = mark.id
  } else {
    const count = state.marks.filter((m) => m.kind === 'volta').length
    const mark: Mark = {
      id: uid('v'),
      kind: 'volta',
      name: `换结尾反复 ${count + 1}`,
      startId: d.startId!,
      firstStartId: d.firstStartId!,
      firstEndId: d.firstEndId!,
      secondStartId: d.secondStartId!,
      secondEndId: d.secondEndId!,
    }
    state.marks.push(mark)
    state.selectedMarkId = mark.id
  }
  state.picker = null
  recompute()
}

// —— 选中 / 定位 / 走步 ——

export function selectMeasure(id: string): void {
  state.selectedMeasureId = state.selectedMeasureId === id ? null : id
}

/** 从展开条或“定位”按钮回到原谱：选中并请求滚动到卡片。 */
export function focusMeasure(id: string): void {
  state.selectedMeasureId = id
  state.focusMeasureId = id
  state.flashMeasureId = id
  state.focusNonce += 1
  window.setTimeout(() => {
    if (state.flashMeasureId === id) state.flashMeasureId = null
  }, 1600)
}

export function selectMark(id: string | null): void {
  state.selectedMarkId = id
}

export function locateMark(id: string): void {
  state.selectedMarkId = id
  // 让 MarksPanel 中的对应行滚动进视图。
  window.setTimeout(() => {
    document
      .getElementById(`mark-row-${id}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, 30)
}

export function setActivePos(pos: number): void {
  if (!state.expansion) return
  state.activePos = Math.min(Math.max(1, Math.round(pos)), state.expansion.steps.length)
}

export function stepNext(): void {
  setActivePos(state.activePos + 1)
}

export function stepPrev(): void {
  setActivePos(state.activePos - 1)
}

export function toggleAutoplay(): void {
  state.autoplay = !state.autoplay
}

export function openPrint(): void {
  state.printOpen = true
}

export function closePrint(): void {
  state.printOpen = false
  state.autoplay = false
}

// 模块加载即载入练习一，保证直接打开页面就有完整内容。
loadExercise('ex1')

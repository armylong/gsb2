import { computed, reactive, readonly } from 'vue'
import { EXERCISES, instantiateExercise } from '../chem/exercises'
import type { EquationState, EquationTerm, ReadonlyEquationState, Side } from '../chem/types'

interface Snapshot {
  equation: EquationState
  exerciseId: string
}

const HISTORY_LIMIT = 100

function cloneTerm(term: Readonly<EquationTerm>): EquationTerm {
  return {
    id: term.id,
    formula: term.formula,
    coefficient: term.coefficient,
    locked: term.locked,
  }
}

function cloneEquation(eq: ReadonlyEquationState): EquationState {
  return {
    id: eq.id,
    title: eq.title,
    maxCoefficient: eq.maxCoefficient,
    left: eq.left.map(cloneTerm),
    right: eq.right.map(cloneTerm),
  }
}

const initial = instantiateExercise(EXERCISES[0])

const state = reactive({
  equation: initial,
  exerciseId: EXERCISES[0].id,
  history: [] as Snapshot[],
  future: [] as Snapshot[],
  /** 当前查看的元素：独立于撤销栈，撤销/重做不会清空 */
  selectedElement: null as string | null,
  /** 高亮的项（点击元素后追溯参与项） */
  highlightedTermIds: [] as string[],
})

function takeSnapshot(): Snapshot {
  return {
    equation: cloneEquation(state.equation),
    exerciseId: state.exerciseId,
  }
}

/** 把 src 的内容原地写入 dst，保持 dst 的响应式代理身份不变 */
function copyInto(dst: EquationState, src: ReadonlyEquationState) {
  dst.id = src.id
  dst.title = src.title
  dst.maxCoefficient = src.maxCoefficient
  dst.left.splice(0, dst.left.length, ...src.left.map(cloneTerm))
  dst.right.splice(0, dst.right.length, ...src.right.map(cloneTerm))
}

function restore(snapshot: Snapshot) {
  copyInto(state.equation, snapshot.equation)
  state.exerciseId = snapshot.exerciseId
}

/** 所有修改入口在改动前调用：把当前状态压入历史并清空 redo 栈 */
function commit() {
  state.history.push(takeSnapshot())
  if (state.history.length > HISTORY_LIMIT) state.history.shift()
  state.future = []
}

function findTerm(termId: string): { term: EquationTerm; side: Side } | null {
  for (const side of ['left', 'right'] as Side[]) {
    const term = state.equation[side].find((t) => t.id === termId)
    if (term) return { term, side }
  }
  return null
}

let idCounter = 0
function newTermId(): string {
  idCounter += 1
  return `custom_${Date.now().toString(36)}_${idCounter}`
}

export function useStore() {
  const canUndo = computed(() => state.history.length > 0)
  const canRedo = computed(() => state.future.length > 0)

  function undo() {
    const prev = state.history.pop()
    if (!prev) return
    state.future.push(takeSnapshot())
    restore(prev)
    // selectedElement 不动，满足“撤销后保留当前查看的元素”
  }

  function redo() {
    const next = state.future.pop()
    if (!next) return
    state.history.push(takeSnapshot())
    restore(next)
  }

  function loadExercise(exerciseId: string) {
    const preset = EXERCISES.find((e) => e.id === exerciseId)
    if (!preset) return
    commit()
    copyInto(state.equation, instantiateExercise(preset))
    state.exerciseId = preset.id
    state.selectedElement = null
    state.highlightedTermIds = []
  }

  function setCoefficient(termId: string, value: number | null) {
    const found = findTerm(termId)
    if (!found || found.term.locked) return
    if (value !== null && (value < 1 || value > state.equation.maxCoefficient)) return
    commit()
    found.term.coefficient = value
  }

  function nudgeCoefficient(termId: string, delta: number) {
    const found = findTerm(termId)
    if (!found || found.term.locked) return
    const current = found.term.coefficient ?? 0
    const next = current + delta
    if (next < 1 || next > state.equation.maxCoefficient) return
    commit()
    found.term.coefficient = next
  }

  function toggleLock(termId: string) {
    const found = findTerm(termId)
    if (!found) return
    commit()
    if (found.term.locked) {
      found.term.locked = false
    } else {
      if (found.term.coefficient === null) found.term.coefficient = 1
      found.term.locked = true
    }
  }

  function setFormula(termId: string, formula: string) {
    const found = findTerm(termId)
    if (!found) return
    commit()
    found.term.formula = formula
  }

  function addTerm(side: Side) {
    commit()
    state.equation[side].push({
      id: newTermId(),
      formula: '',
      coefficient: null,
      locked: false,
    })
  }

  function removeTerm(termId: string) {
    const found = findTerm(termId)
    if (!found) return
    commit()
    const list = state.equation[found.side]
    const idx = list.findIndex((t) => t.id === termId)
    list.splice(idx, 1)
    state.highlightedTermIds = state.highlightedTermIds.filter((id) => id !== termId)
  }

  function selectElement(element: string | null) {
    state.selectedElement = element
  }

  function setHighlightedTerms(termIds: string[]) {
    state.highlightedTermIds = [...termIds]
  }

  /** 用约分后的系数整体替换（未锁定项才可改；锁定项不参与则拒绝） */
  function applyReducedCoefficients(values: (number | null)[]) {
    const all: EquationTerm[] = [...state.equation.left, ...state.equation.right]
    if (values.length !== all.length) return
    commit()
    all.forEach((term, i) => {
      if (!term.locked) term.coefficient = values[i]
    })
  }

  /** 从保存的文件恢复（题目或课堂过程），重建历史为单条初始快照 */
  function restoreFromEquation(eq: ReadonlyEquationState, exerciseId: string) {
    state.history = [takeSnapshot()]
    state.future = []
    copyInto(state.equation, eq)
    state.exerciseId = exerciseId
    state.selectedElement = null
    state.highlightedTermIds = []
  }

  function resetCurrentExercise() {
    loadExercise(state.exerciseId)
  }

  return {
    state: readonly(state),
    canUndo,
    canRedo,
    undo,
    redo,
    loadExercise,
    setCoefficient,
    nudgeCoefficient,
    toggleLock,
    setFormula,
    addTerm,
    removeTerm,
    selectElement,
    setHighlightedTerms,
    applyReducedCoefficients,
    restoreFromEquation,
    resetCurrentExercise,
  }
}

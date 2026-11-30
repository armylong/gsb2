import { computed, reactive, ref, watch } from 'vue'
import { builtinExercise } from './engine/builtin'
import { clone } from './engine/id'
import { pruneAnswers, visibleExplanations, visibleQuestions } from './engine/visibility'
import { diagnose } from './engine/diagnostics'
import { parseExercise, exportExercise } from './engine/serialize'
import {
  addExplanation as addExplanationMutation,
  addOption as addOptionMutation,
  addQuestion as addQuestionMutation,
  deleteOption as deleteOptionMutation,
  deleteQuestion as deleteQuestionMutation,
  duplicateQuestion as duplicateQuestionMutation,
  type ConditionFix,
} from './engine/mutations'
import type { AnswerMap, ConditionGroup, Exercise, Explanation, Question } from './engine/types'

const STORAGE_KEY = 'quiz-condition-editor:v1'
const ANSWERS_KEY = 'quiz-condition-editor:answers:v1'
const VIEW_KEY = 'quiz-condition-editor:view:v1'
const HISTORY_LIMIT = 60

type ViewName = 'edit' | 'preview'

interface PersistedState {
  exercise: Exercise
}

function loadExercise(): Exercise {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return builtinExercise()
    const parsed = JSON.parse(raw) as PersistedState
    if (!parsed.exercise || !Array.isArray(parsed.exercise.questions)) return builtinExercise()
    return parsed.exercise
  } catch {
    return builtinExercise()
  }
}

function loadAnswers(): AnswerMap {
  try {
    const raw = localStorage.getItem(ANSWERS_KEY)
    return raw ? (JSON.parse(raw) as AnswerMap) : {}
  } catch {
    return {}
  }
}

interface State {
  exercise: Exercise
  answers: AnswerMap
  view: ViewName
  /** 最近一次结构性操作产生的条件修正提示 */
  lastFixes: ConditionFix[]
  undoStack: Exercise[]
  redoStack: Exercise[]
}

const state = reactive<State>({
  exercise: loadExercise(),
  answers: {},
  view: (localStorage.getItem(VIEW_KEY) as ViewName) || 'edit',
  lastFixes: [],
  undoStack: [],
  redoStack: [],
})

// 恢复试答后立即按当前练习结构清理失效答案
state.answers = pruneAnswers(state.exercise, loadAnswers())

function safeStorageSet(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // 测试环境或隐私模式下 localStorage 可能不可用，忽略持久化失败
  }
}

function persist() {
  const payload: PersistedState = { exercise: state.exercise }
  safeStorageSet(STORAGE_KEY, JSON.stringify(payload))
}

watch(
  () => state.exercise,
  () => persist(),
  { deep: true },
)
watch(
  () => state.answers,
  (answers) => safeStorageSet(ANSWERS_KEY, JSON.stringify(answers)),
  { deep: true },
)
watch(
  () => state.view,
  (view) => safeStorageSet(VIEW_KEY, view),
)

/** 编辑页“条件修正提示”是否展开，每次结构性操作后自动展开 */
const fixToastVisible = ref(true)

/** 结构性变更统一入口：压入撤销栈，并清理因此失效的试答 */
function commit(next: Exercise, fixes: ConditionFix[] = []) {
  state.undoStack.push(clone(state.exercise))
  if (state.undoStack.length > HISTORY_LIMIT) state.undoStack.shift()
  state.redoStack = []
  state.exercise = next
  state.lastFixes = fixes
  fixToastVisible.value = true
  state.answers = pruneAnswers(state.exercise, state.answers)
}

function setView(view: ViewName) {
  state.view = view
}

function setAnswers(questionId: string, optionIds: string[]) {
  const next = { ...state.answers, [questionId]: optionIds }
  state.answers = pruneAnswers(state.exercise, next)
}

function resetAnswers() {
  state.answers = {}
}

function undo() {
  const prev = state.undoStack.pop()
  if (!prev) return
  state.redoStack.push(clone(state.exercise))
  state.exercise = prev
  state.lastFixes = []
  state.answers = pruneAnswers(state.exercise, state.answers)
}

function redo() {
  const next = state.redoStack.pop()
  if (!next) return
  state.undoStack.push(clone(state.exercise))
  state.exercise = next
  state.answers = pruneAnswers(state.exercise, state.answers)
}

function removeOption(questionId: string, optionId: string) {
  const { exercise, fixes } = deleteOptionMutation(state.exercise, questionId, optionId)
  commit(exercise, fixes)
}

function removeQuestion(questionId: string) {
  const { exercise, fixes } = deleteQuestionMutation(state.exercise, questionId)
  commit(exercise, fixes)
}

function duplicateQuestion(questionId: string) {
  const { exercise, fixes } = duplicateQuestionMutation(state.exercise, questionId)
  commit(exercise, fixes)
}

function insertQuestion(afterIndex: number) {
  const { exercise } = addQuestionMutation(state.exercise, afterIndex)
  commit(exercise)
}

function appendOption(questionId: string) {
  const { exercise } = addOptionMutation(state.exercise, questionId)
  commit(exercise)
}

function updateExerciseTitle(title: string) {
  state.exercise.title = title
}

function updateQuestion(questionId: string, patch: Partial<Pick<Question, 'title' | 'type'>>) {
  const q = state.exercise.questions.find((x) => x.id === questionId)
  if (!q) return
  Object.assign(q, patch)
  // 单选/多选切换后清理不合法的试答
  state.answers = pruneAnswers(state.exercise, state.answers)
}

function updateOption(questionId: string, optionId: string, text: string) {
  const q = state.exercise.questions.find((x) => x.id === questionId)
  q?.options.find((o) => o.id === optionId) && (q!.options.find((o) => o.id === optionId)!.text = text)
}

function setQuestionCondition(questionId: string, group: ConditionGroup | null) {
  const q = state.exercise.questions.find((x) => x.id === questionId)
  if (q) q.visibleWhen = group
  state.answers = pruneAnswers(state.exercise, state.answers)
}

function updateExplanation(
  explanationId: string,
  patch: Partial<Pick<Explanation, 'title' | 'body' | 'anchorQuestionId' | 'visibleWhen'>>,
) {
  const e = state.exercise.explanations.find((x) => x.id === explanationId)
  if (!e) return
  Object.assign(e, patch)
  state.answers = pruneAnswers(state.exercise, state.answers)
}

function insertExplanation() {
  const { exercise } = addExplanationMutation(state.exercise)
  commit(exercise)
}

function importExercise(json: string) {
  const exercise = parseExercise(json)
  commit(exercise, [])
  state.answers = {}
}

function exportCurrentExercise(): string {
  return exportExercise(state.exercise)
}

function resetToBuiltin() {
  commit(builtinExercise(), [])
  state.answers = {}
}

const diagnostics = computed(() => diagnose(state.exercise))
const visibleQuestionList = computed(() => visibleQuestions(state.exercise, state.answers))
const visibleExplanationList = computed(() =>
  visibleExplanations(state.answers, state.exercise.explanations),
)
const canUndo = computed(() => state.undoStack.length > 0)
const canRedo = computed(() => state.redoStack.length > 0)

export function useStore() {
  return {
    // 写入统一走下面的 mutation 方法；组件通过 state 读取响应式数据
    state,
    rawState: state,
    /** 未加包装的练习对象，供需要 Exercise 可变类型的引擎函数使用 */
    exercise: computed(() => state.exercise),
    diagnostics,
    visibleQuestionList,
    visibleExplanationList,
    canUndo,
    canRedo,
    fixToastVisible,
    setView,
    setAnswers,
    resetAnswers,
    undo,
    redo,
    removeOption,
    removeQuestion,
    duplicateQuestion,
    insertQuestion,
    appendOption,
    insertExplanation,
    updateExerciseTitle,
    updateQuestion,
    updateOption,
    setQuestionCondition,
    updateExplanation,
    importExercise,
    exportCurrentExercise,
    resetToBuiltin,
  }
}

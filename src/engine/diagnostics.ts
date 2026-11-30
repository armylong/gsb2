import { evalConditionGroup, evalPredicate } from './conditions'
import { enumerateAnswerPaths, firstSatisfyingPath } from './paths'
import type {
  AnswerMap,
  AnswerPath,
  ConditionGroup,
  Exercise,
  Explanation,
  PathStep,
  Predicate,
  Question,
} from './types'

export type DiagnosticKind =
  | 'future-reference' // 引用了排在自己后面的题目
  | 'unreachable' // 被前面的分支挡住，永远到不了
  | 'dangling-question' // 引用了不存在的题目
  | 'empty-predicate' // 谓词没有选中任何选项（恒不成立）
  | 'dangling-option' // 引用了已删除的选项

export interface Diagnostic {
  kind: DiagnosticKind
  /** 诊断对象类型与 id，方便界面定位 */
  target:
    | { type: 'question'; id: string }
    | { type: 'explanation'; id: string }
  /** 出问题的具体谓词（null 表示目标整体不可达） */
  predicate: Predicate | null
  message: string
  /** 一条能说明问题的可行答题路径；不可达时为 null */
  witnessPath: AnswerMap | null
  /** 不可达时：最接近满足的可行路径，以及该路径下仍不成立的谓词 */
  nearPath?: AnswerMap | null
  blockedPredicates?: Predicate[]
}

/** 在所有可行路径中找“满足谓词数最多”的一条，并返回未满足的谓词 */
export function closestPath(
  group: ConditionGroup,
  paths: AnswerPath,
): { path: AnswerMap; blockedPredicates: Predicate[] } | null {
  let best: { path: AnswerMap; score: number; blocked: Predicate[] } | null = null
  for (const path of paths) {
    const satisfied = group.predicates.filter((p) => evalPredicate(p, path)).length
    const blocked = group.predicates.filter((p) => !evalPredicate(p, path))
    if (!best || satisfied > best.score) {
      best = { path, score: satisfied, blocked }
    }
  }
  if (!best) return null
  return { path: best.path, blockedPredicates: best.blocked }
}

interface TargetRef {
  type: 'question' | 'explanation'
  id: string
}

function groupsOf(exercise: Exercise): Array<{ ref: TargetRef; index: number; group: ConditionGroup | null }> {
  const out: Array<{ ref: TargetRef; index: number; group: ConditionGroup | null }> = []
  exercise.questions.forEach((q, index) => {
    out.push({ ref: { type: 'question', id: q.id }, index, group: q.visibleWhen })
  })
  exercise.explanations.forEach((e) => {
    const index = e.anchorQuestionId
      ? exercise.questions.findIndex((q) => q.id === e.anchorQuestionId)
      : exercise.questions.length
    out.push({ ref: { type: 'explanation', id: e.id }, index, group: e.visibleWhen })
  })
  return out
}

function questionIndexById(exercise: Exercise, id: string): number {
  return exercise.questions.findIndex((q) => q.id === id)
}

function optionExists(exercise: Exercise, questionId: string, optionId: string): boolean {
  const q = exercise.questions.find((x) => x.id === questionId)
  return !!q?.options.some((o) => o.id === optionId)
}

/** 把一条答案路径转成带题目标题、选项文案的可读步骤（只保留可见题目） */
export function toPathSteps(exercise: Exercise, answers: AnswerMap): PathStep[] {
  const steps: PathStep[] = []
  exercise.questions.forEach((q, index) => {
    if (!(q.id in answers)) return
    const selected = answers[q.id]
    steps.push({
      questionId: q.id,
      questionIndex: index,
      questionTitle: q.title,
      selectedOptionTexts: selected.map((oid) => {
        const opt = q.options.find((o) => o.id === oid)
        return opt ? opt.text : `（已删除选项 ${oid}）`
      }),
      empty: selected.length === 0,
    })
  })
  return steps
}

/**
 * 对整份练习做静态诊断：
 * 1. 悬空引用（题目/选项已删除）、空谓词
 * 2. 引用排在自身之后的题目（编辑时标红提示）
 * 3. 条件永远无法满足 —— 被前面分支挡住、永远到不了
 */
export function diagnose(exercise: Exercise): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const { paths } = enumerateAnswerPaths(exercise)
  const targets = groupsOf(exercise)

  for (const { ref, index, group } of targets) {
    if (!group) continue

    // 1. 谓词级别检查
    for (const predicate of group.predicates) {
      const refIndex = questionIndexById(exercise, predicate.questionId)
      if (refIndex === -1) {
        diagnostics.push({
          kind: 'dangling-question',
          target: ref,
          predicate,
          message: `引用了不存在的题目 ${predicate.questionId}`,
          witnessPath: null,
        })
        continue
      }
      if (predicate.optionIds.length === 0) {
        diagnostics.push({
          kind: 'empty-predicate',
          target: ref,
          predicate,
          message: `对「${exercise.questions[refIndex].title}」的条件没有选择任何选项，该条件恒不成立`,
          witnessPath: null,
        })
      } else {
        const missing = predicate.optionIds.filter((oid) => !optionExists(exercise, predicate.questionId, oid))
        if (missing.length > 0) {
          diagnostics.push({
            kind: 'dangling-option',
            target: ref,
            predicate,
            message: `「${exercise.questions[refIndex].title}」中有 ${missing.length} 个选项已被删除`,
            witnessPath: null,
          })
        }
      }
      // 2. 后续问题引用
      if (refIndex >= index) {
        diagnostics.push({
          kind: 'future-reference',
          target: ref,
          predicate,
          message: `引用了排在后面的题目「${exercise.questions[refIndex].title}」，作答时该答案尚不存在`,
          witnessPath: null,
        })
      }
    }

    // 3. 整体可达性：枚举所有可行路径，没有一条满足即不可达
    if (group.predicates.length > 0) {
      const witness = firstSatisfyingPath(group, paths)
      if (!witness) {
        const near = closestPath(group, paths)
        diagnostics.push({
          kind: 'unreachable',
          target: ref,
          predicate: null,
          message: '没有任何可行答题路径能满足该条件，它被前面的分支挡住，永远不会显示',
          witnessPath: null,
          nearPath: near?.path ?? null,
          blockedPredicates: near?.blockedPredicates ?? [],
        })
      }
    }
  }

  return diagnostics
}

/** 取某个目标的诊断（界面按题目/讲解聚合显示） */
export function diagnosticsFor(diagnostics: Diagnostic[], type: 'question' | 'explanation', id: string): Diagnostic[] {
  return diagnostics.filter((d) => d.target.type === type && d.target.id === id)
}

/** 为指定条件组找一条能让它成立的可行路径（“能说明问题的答题路径”） */
export function witnessFor(exercise: Exercise, group: ConditionGroup | null): AnswerMap | null {
  if (!group) return null
  const { paths }: { paths: AnswerPath } = enumerateAnswerPaths(exercise)
  return firstSatisfyingPath(group, paths)
}

/** 预览时实时计算：当前试答下哪些讲解会出现 */
export function explanationsShown(exercise: Exercise, answers: AnswerMap): Explanation[] {
  return exercise.explanations.filter((e) => evalConditionGroup(e.visibleWhen, answers))
}

export type { Question }

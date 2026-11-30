import type { AnswerMap, ConditionGroup, Exercise, Predicate } from './types'

/** 单个谓词：作答中包含被引用选项中的任意一个即成立（选项之间是“或”） */
export function evalPredicate(predicate: Predicate, answers: AnswerMap): boolean {
  const selected = new Set(answers[predicate.questionId] ?? [])
  return predicate.optionIds.some((oid) => selected.has(oid))
}

/** 条件组求值：all = 全满足，any = 满足其一；空组约定为成立（true） */
export function evalConditionGroup(group: ConditionGroup | null | undefined, answers: AnswerMap): boolean {
  if (!group || group.predicates.length === 0) return true
  if (group.conjunction === 'all') {
    return group.predicates.every((p) => evalPredicate(p, answers))
  }
  return group.predicates.some((p) => evalPredicate(p, answers))
}

/** 判断一组答案是否让某条件“可满足”（用于静态路径枚举，不改变数据） */
export function groupSatisfiableUnder(group: ConditionGroup, answers: AnswerMap): boolean {
  return evalConditionGroup(group, answers)
}

function questionTitle(exercise: Exercise, questionId: string): string {
  return exercise.questions.find((q) => q.id === questionId)?.title ?? `（已删除题目 ${questionId}）`
}

function optionText(exercise: Exercise, questionId: string, optionId: string): string {
  const q = exercise.questions.find((x) => x.id === questionId)
  return q?.options.find((o) => o.id === optionId)?.text ?? `（已删除选项 ${optionId}）`
}

/** 谓词的人类可读描述 */
export function describePredicate(exercise: Exercise, predicate: Predicate): string {
  const qTitle = questionTitle(exercise, predicate.questionId)
  if (predicate.optionIds.length === 0) return `${qTitle} 选择了（空条件）`
  const texts = predicate.optionIds.map((oid) => optionText(exercise, predicate.questionId, oid))
  return `${qTitle} 选了「${texts.join('」或「')}」`
}

/** 条件组的人类可读描述 */
export function describeGroup(exercise: Exercise, group: ConditionGroup | null | undefined): string {
  if (!group || group.predicates.length === 0) return '无条件（始终显示）'
  const joiner = group.conjunction === 'all' ? ' 且 ' : ' 或 '
  return group.predicates.map((p) => describePredicate(exercise, p)).join(joiner)
}

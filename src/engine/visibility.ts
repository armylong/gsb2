import { evalConditionGroup } from './conditions'
import type { AnswerMap, Exercise, Question } from './types'

/** 按顺序计算当前试答下真正可见的题目 */
export function visibleQuestions(exercise: Exercise, answers: AnswerMap): Question[] {
  const visible: Question[] = []
  for (const question of exercise.questions) {
    if (evalConditionGroup(question.visibleWhen, answers)) {
      visible.push(question)
    }
  }
  return visible
}

/**
 * 练习结构变化后清理试答：
 * - 已删除题目的答案移除
 * - 已删除选项的 id 从答案中剔除
 * - 当前不可见题目的答案移除（“失效答案从当前试答清掉”）
 */
export function pruneAnswers(exercise: Exercise, answers: AnswerMap): AnswerMap {
  const pruned: AnswerMap = {}
  for (const question of exercise.questions) {
    if (!evalConditionGroup(question.visibleWhen, answers)) continue
    const optionIds = new Set(question.options.map((o) => o.id))
    const current = answers[question.id]
    if (!current) continue
    const kept = current.filter((oid) => optionIds.has(oid))
    if (question.type === 'single') {
      pruned[question.id] = kept.slice(0, 1)
    } else {
      pruned[question.id] = kept
    }
  }
  return pruned
}

/** 当前试答下可见的讲解 */
export function visibleExplanations<T extends { anchorQuestionId: string | null; visibleWhen: unknown }>(
  answers: AnswerMap,
  explanations: T[],
): T[] {
  return explanations.filter((e) => evalConditionGroup(e.visibleWhen as never, answers))
}

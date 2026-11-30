import { clone } from './id'
import { uid } from './id'
import type { ConditionGroup, Exercise, Explanation, Option, Predicate, Question } from './types'

/** 一次变更对条件引用造成的修正，用于界面提示与撤销说明 */
export interface ConditionFix {
  target: { type: 'question' | 'explanation'; id: string; title: string }
  predicateQuestionId: string
  /** removed = 删掉悬空选项；removedPredicate = 整个谓词被清空后移除；removedGroup = 条件组变空后整个条件移除 */
  action: 'removed-option' | 'removed-predicate' | 'removed-group' | 'repointed'
  detail: string
}

export interface MutationResult {
  exercise: Exercise
  fixes: ConditionFix[]
}

function mapPredicates(
  group: ConditionGroup | null,
  fn: (p: Predicate) => Predicate | null,
): ConditionGroup | null {
  if (!group) return null
  const predicates = group.predicates
    .map(fn)
    .filter((p): p is Predicate => p !== null)
  if (predicates.length === 0) return null
  return { ...group, predicates }
}

function titleOf(exercise: Exercise, type: 'question' | 'explanation', id: string): string {
  if (type === 'question') return exercise.questions.find((q) => q.id === id)?.title ?? id
  return exercise.explanations.find((e) => e.id === id)?.title ?? id
}

function fixGroupAfterOptionDelete(
  exercise: Exercise,
  group: ConditionGroup | null,
  questionId: string,
  optionId: string,
  ref: { type: 'question' | 'explanation'; id: string },
  fixes: ConditionFix[],
): ConditionGroup | null {
  if (!group) return null
  return mapPredicates(group, (p) => {
    if (p.questionId !== questionId || !p.optionIds.includes(optionId)) return p
    const remaining = p.optionIds.filter((oid) => oid !== optionId)
    if (remaining.length > 0) {
      fixes.push({
        target: { ...ref, title: titleOf(exercise, ref.type, ref.id) },
        predicateQuestionId: questionId,
        action: 'removed-option',
        detail: `移除了对已删除选项的引用`,
      })
      return { ...p, optionIds: remaining }
    }
    fixes.push({
      target: { ...ref, title: titleOf(exercise, ref.type, ref.id) },
      predicateQuestionId: questionId,
      action: 'removed-predicate',
      detail: `谓词引用的选项全部被删除，已移除该谓词`,
    })
    return null
  })
}

/**
 * 删除选项：同时在同一个操作里修正所有引用了该选项的条件。
 * 修正规则：
 * - 谓词还引用了别的选项 -> 仅剔除该选项
 * - 谓词只剩这一个选项 -> 移除整个谓词
 * - 条件组因此变空 -> 整个条件移除（目标变为始终可见）
 */
export function deleteOption(exercise: Exercise, questionId: string, optionId: string): MutationResult {
  const next = clone(exercise)
  const fixes: ConditionFix[] = []

  next.questions = next.questions.map((q) => {
    if (q.id !== questionId) {
      const before = q.visibleWhen
      q.visibleWhen = fixGroupAfterOptionDelete(next, before, questionId, optionId, { type: 'question', id: q.id }, fixes)
      if (before && !q.visibleWhen) {
        fixes.push({
          target: { type: 'question', id: q.id, title: q.title },
          predicateQuestionId: questionId,
          action: 'removed-group',
          detail: '条件组全部谓词失效，题目变为始终显示',
        })
      }
      return q
    }
    q.options = q.options.filter((o: Option) => o.id !== optionId)
    return q
  })

  next.explanations = next.explanations.map((e) => {
    const before = e.visibleWhen
    e.visibleWhen = fixGroupAfterOptionDelete(next, before, questionId, optionId, { type: 'explanation', id: e.id }, fixes)
    if (before && !e.visibleWhen) {
      fixes.push({
        target: { type: 'explanation', id: e.id, title: e.title },
        predicateQuestionId: questionId,
        action: 'removed-group',
        detail: '条件组全部谓词失效，讲解变为始终显示',
      })
    }
    return e
  })

  return { exercise: next, fixes }
}

/** 删除题目：清理它的选项、所有指向它的条件，以及以它为锚点的讲解锚点 */
export function deleteQuestion(exercise: Exercise, questionId: string): MutationResult {
  const next = clone(exercise)
  const fixes: ConditionFix[] = []

  const stripRefs = (
    group: ConditionGroup | null,
    ref: { type: 'question' | 'explanation'; id: string },
  ): ConditionGroup | null =>
    mapPredicates(group, (p) => {
      if (p.questionId !== questionId) return p
      fixes.push({
        target: { ...ref, title: titleOf(next, ref.type, ref.id) },
        predicateQuestionId: questionId,
        action: 'removed-predicate',
        detail: '引用的题目已删除，已移除该谓词',
      })
      return null
    })

  next.questions = next.questions
    .filter((q) => q.id !== questionId)
    .map((q) => ({ ...q, visibleWhen: stripRefs(q.visibleWhen, { type: 'question', id: q.id }) }))

  next.explanations = next.explanations.map((e) => {
    e.visibleWhen = stripRefs(e.visibleWhen, { type: 'explanation', id: e.id })
    if (e.anchorQuestionId === questionId) e.anchorQuestionId = null
    return e
  })

  return { exercise: next, fixes }
}

/**
 * 复制题目：深拷贝题目与选项（生成新 id），插在原题之后。
 * 可见条件里指向原题的引用保持指向原题（复制题默认无条件显示），
 * 其它题目的引用不受影响 —— 全部旧引用原样保留。
 */
export function duplicateQuestion(exercise: Exercise, questionId: string): MutationResult {
  const next = clone(exercise)
  const index = next.questions.findIndex((q) => q.id === questionId)
  if (index === -1) return { exercise: next, fixes: [] }

  const source = next.questions[index]
  const idMap = new Map<string, string>()
  const newQuestionId = uid('q')
  const copy: Question = {
    ...source,
    id: newQuestionId,
    title: `${source.title}（副本）`,
    options: source.options.map((o) => {
      const newId = uid('o')
      idMap.set(o.id, newId)
      return { ...o, id: newId }
    }),
    // 副本的条件继续引用“原题”的选项，而不是自己的新选项；
    // 若条件引用的就是被复制题本身（自引用），重映射到副本的新 id
    visibleWhen: remapSelfRefs(source.visibleWhen, source.id, newQuestionId, idMap),
  }

  next.questions.splice(index + 1, 0, copy)
  return { exercise: next, fixes: [] }
}

function remapSelfRefs(
  group: ConditionGroup | null,
  selfQuestionId: string,
  newQuestionId: string,
  optionIdMap: Map<string, string>,
): ConditionGroup | null {
  if (!group) return null
  return {
    ...group,
    predicates: group.predicates.map((p) =>
      p.questionId === selfQuestionId
        ? {
            questionId: newQuestionId,
            optionIds: p.optionIds.map((oid) => optionIdMap.get(oid) ?? oid),
          }
        : p,
    ),
  }
}

/** 在指定位置插入新题目 */
export function addQuestion(exercise: Exercise, afterIndex: number): { exercise: Exercise; question: Question } {
  const next = clone(exercise)
  const question: Question = {
    id: uid('q'),
    type: 'single',
    title: '新题目',
    options: [
      { id: uid('o'), text: '选项 A' },
      { id: uid('o'), text: '选项 B' },
    ],
    visibleWhen: null,
  }
  next.questions.splice(afterIndex + 1, 0, question)
  return { exercise: next, question }
}

/** 给题目追加一个选项 */
export function addOption(exercise: Exercise, questionId: string): { exercise: Exercise; option: Option } {
  const next = clone(exercise)
  const question = next.questions.find((q) => q.id === questionId)
  if (!question) throw new Error(`题目不存在：${questionId}`)
  const option: Option = { id: uid('o'), text: `选项 ${String.fromCharCode(65 + question.options.length)}` }
  question.options.push(option)
  return { exercise: next, option }
}

/** 新增讲解片段 */
export function addExplanation(exercise: Exercise): { exercise: Exercise; explanation: Explanation } {
  const next = clone(exercise)
  const explanation: Explanation = {
    id: uid('e'),
    anchorQuestionId: next.questions[next.questions.length - 1]?.id ?? null,
    title: '新讲解',
    body: '',
    visibleWhen: null,
  }
  next.explanations.push(explanation)
  return { exercise: next, explanation }
}

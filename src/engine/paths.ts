import { evalConditionGroup } from './conditions'
import type { AnswerMap, AnswerPath, Exercise, Question } from './types'

/** 路径枚举的安全上限，防止指数爆炸；一般练习远小于此值 */
export const MAX_PATHS = 10000

export interface EnumerationResult {
  paths: AnswerPath
  /** 触达上限被截断时为 true */
  truncated: boolean
}

function multiSubsets(question: Question): string[][] {
  const n = question.options.length
  const total = 1 << n
  const subsets: string[][] = []
  for (let mask = 0; mask < total; mask++) {
    const picked: string[] = []
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i)) picked.push(question.options[i].id)
    }
    subsets.push(picked)
  }
  return subsets
}

/**
 * 枚举所有“可行答题路径”。
 * - 按题目顺序处理，只有在当前已累积答案下可见的题目才进入路径
 * - 单选题：每个选项一个分支，外加“未作答”分支（评审中途可能停在该题）
 * - 多选题：选项集合的全部子集（含空集 —— 显式覆盖“多选空集”场景）
 */
export function enumerateAnswerPaths(exercise: Exercise): EnumerationResult {
  let paths: AnswerPath = [{}]
  let truncated = false

  for (const question of exercise.questions) {
    const next: AnswerPath = []
    for (const answers of paths) {
      // 只有当前累积答案下可见的题目才进入路径，不可见则原样向后传递
      if (!evalConditionGroup(question.visibleWhen, answers)) {
        next.push(answers)
        continue
      }

      if (question.type === 'single') {
        next.push({ ...answers, [question.id]: [] })
        for (const option of question.options) {
          next.push({ ...answers, [question.id]: [option.id] })
        }
      } else {
        for (const subset of multiSubsets(question)) {
          next.push({ ...answers, [question.id]: subset })
        }
      }
    }
    if (next.length > MAX_PATHS) {
      truncated = true
      paths = next.slice(0, MAX_PATHS)
    } else {
      paths = next
    }
  }

  return { paths, truncated }
}
/** 条件组是否存在至少一条可行路径使其成立 */
export function anyPathSatisfies(group: ConditionGroupLike, paths: AnswerPath): boolean {
  return paths.some((answers) => evalConditionGroup(group, answers))
}

type ConditionGroupLike = NonNullable<Question['visibleWhen']>

/** 取第一条让条件组成立的路径（用于生成“能说明问题的答题路径”） */
export function firstSatisfyingPath(group: ConditionGroupLike, paths: AnswerPath): AnswerMap | null {
  return paths.find((answers) => evalConditionGroup(group, answers)) ?? null
}

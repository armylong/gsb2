/**
 * 练习领域模型与类型定义
 */

export type QuestionType = 'single' | 'multi'

export interface Option {
  id: string
  text: string
}

export interface Question {
  id: string
  type: QuestionType
  title: string
  options: Option[]
  /** 为 null/空数组表示无条件可见（第一题通常如此） */
  visibleWhen: ConditionGroup | null
}

/** 组合方式：all = 全满足，any = 满足其一 */
export type Conjunction = 'all' | 'any'

export interface ConditionGroup {
  conjunction: Conjunction
  predicates: Predicate[]
}

export interface Predicate {
  /** 被引用题目的 id */
  questionId: string
  optionIds: string[]
}

export interface Explanation {
  id: string
  /** 锚点题目：讲解显示在该题之后；null 表示放在整份练习末尾 */
  anchorQuestionId: string | null
  title: string
  body: string
  visibleWhen: ConditionGroup | null
}

export interface Exercise {
  title: string
  questions: Question[]
  explanations: Explanation[]
}

/** 试答：题目 id -> 选中的选项 id 列表（单选长度为 1，多选可为空数组） */
export type AnswerMap = Record<string, string[]>

/** 一条可行答题路径：覆盖路径上每道可见题目的作答 */
export type AnswerPath = AnswerMap[]

/** 供界面展示的精简路径步骤 */
export interface PathStep {
  questionId: string
  questionIndex: number
  questionTitle: string
  selectedOptionTexts: string[]
  /** 该题未作答（多选空集）时为 true */
  empty: boolean
}

/** 结构化校验练习时抛出的错误 */
export class ExerciseValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExerciseValidationError'
  }
}

export {}


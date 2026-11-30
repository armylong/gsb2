import { ExerciseValidationError } from './types'
import type { Exercise } from './types'

const VERSION = 1
const MAGIC = 'quiz-condition-editor'

interface ExportEnvelope {
  app: typeof MAGIC
  version: number
  exportedAt: string
  exercise: Exercise
}

/** 导出整份练习为 JSON 字符串 */
export function exportExercise(exercise: Exercise): string {
  const envelope: ExportEnvelope = {
    app: MAGIC,
    version: VERSION,
    exportedAt: new Date().toISOString(),
    exercise,
  }
  return JSON.stringify(envelope, null, 2)
}

/** 解析并校验导入的练习文件，结构不合法时抛 ExerciseValidationError */
export function parseExercise(json: string): Exercise {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    throw new ExerciseValidationError('文件不是合法的 JSON')
  }

  // 兼容直接导出 Exercise 本体的情况
  const candidate: unknown =
    typeof raw === 'object' && raw !== null && 'app' in raw && (raw as ExportEnvelope).app === MAGIC
      ? (raw as ExportEnvelope).exercise
      : raw

  return validateExercise(candidate)
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ExerciseValidationError(message)
}

function validateExercise(value: unknown): Exercise {
  assert(value && typeof value === 'object', '练习内容缺失')
  const v = value as Record<string, unknown>
  assert(typeof v.title === 'string', '缺少标题 title')
  assert(Array.isArray(v.questions), 'questions 必须是数组')
  assert(Array.isArray(v.explanations), 'explanations 必须是数组')

  const questionIds = new Set<string>()
  for (const [i, qRaw] of (v.questions as unknown[]).entries()) {
    assert(qRaw && typeof qRaw === 'object', `第 ${i + 1} 题结构非法`)
    const q = qRaw as Record<string, unknown>
    assert(typeof q.id === 'string' && q.id.length > 0, `第 ${i + 1} 题缺少 id`)
    assert(!questionIds.has(q.id as string), `题目 id 重复：${q.id}`)
    questionIds.add(q.id as string)
    assert(q.type === 'single' || q.type === 'multi', `第 ${i + 1} 题类型非法`)
    assert(typeof q.title === 'string', `第 ${i + 1} 题缺少标题`)
    assert(Array.isArray(q.options), `第 ${i + 1} 题选项必须是数组`)
    const optionIds = new Set<string>()
    for (const o of q.options as unknown[]) {
      assert(o && typeof o === 'object', `第 ${i + 1} 题存在非法选项`)
      const opt = o as Record<string, unknown>
      assert(typeof opt.id === 'string' && typeof opt.text === 'string', `第 ${i + 1} 题选项缺字段`)
      assert(!optionIds.has(opt.id as string), `第 ${i + 1} 题选项 id 重复`)
      optionIds.add(opt.id as string)
    }
    if (q.visibleWhen !== null) validateGroup(q.visibleWhen, `第 ${i + 1} 题`)
  }

  for (const [i, eRaw] of (v.explanations as unknown[]).entries()) {
    assert(eRaw && typeof eRaw === 'object', `第 ${i + 1} 条讲解结构非法`)
    const e = eRaw as Record<string, unknown>
    assert(typeof e.id === 'string', `第 ${i + 1} 条讲解缺少 id`)
    assert(typeof e.title === 'string' && typeof e.body === 'string', `第 ${i + 1} 条讲解缺字段`)
    assert(e.anchorQuestionId === null || typeof e.anchorQuestionId === 'string', `第 ${i + 1} 条讲解锚点非法`)
    if (e.visibleWhen !== null) validateGroup(e.visibleWhen, `第 ${i + 1} 条讲解`)
  }

  return value as Exercise
}

function validateGroup(value: unknown, label: string): void {
  assert(value && typeof value === 'object', `${label} 的条件结构非法`)
  const g = value as Record<string, unknown>
  assert(g.conjunction === 'all' || g.conjunction === 'any', `${label} 的 conjunction 非法`)
  assert(Array.isArray(g.predicates), `${label} 的 predicates 必须是数组`)
  for (const p of g.predicates as unknown[]) {
    assert(p && typeof p === 'object', `${label} 存在非法谓词`)
    const pred = p as Record<string, unknown>
    assert(typeof pred.questionId === 'string', `${label} 谓词缺少 questionId`)
    assert(Array.isArray(pred.optionIds) && (pred.optionIds as unknown[]).every((x) => typeof x === 'string'),
      `${label} 谓词 optionIds 必须是字符串数组`)
  }
}

import { FormatDef, FormatId, codeLabel } from './format'
import { Ratio, cmp } from './rational'
import { NeighborInfo, RuleId, roundChoice, lastBit, RULES, RuleDef } from './rounding'

export type ScenarioIntent = 'midpoint' | 'carry' | 'near-zero' | 'plain' | 'overflow'

export interface Demo {
  id: string
  title: string
  input: string
  rule: RuleId
  intent: ScenarioIntent
  /** 这道题是为哪一档准备的；换到另一档时条件可能不成立，属于预期之内 */
  home?: FormatId
  /** 为什么把这道题放进演示 */
  why: string
}

export const DEMOS: Demo[] = [
  {
    id: 'everyday-tenth',
    title: '最常见的 0.1',
    input: '0.1',
    rule: 'nearest',
    intent: 'plain',
    why: '十进制的 0.1 在二进制里写不干净，先看它被夹在哪两个格子上。',
  },
  {
    id: 'positive-midpoint',
    title: '正的中点',
    input: '0.109375',
    rule: 'nearest',
    intent: 'midpoint',
    why: '正好卡在 A 档两个可存值的正中间，用来看末位为偶的规则。',
  },
  {
    id: 'negative-midpoint',
    title: '负的中点',
    input: '-0.109375',
    rule: 'nearest',
    intent: 'midpoint',
    why: '把中点搬到数轴左边，检查学生会不会套用"离零更远"这类错误直觉。',
  },
  {
    id: 'carry-up',
    title: '进位跨过指数分界',
    input: '0.49',
    rule: 'nearest',
    intent: 'carry',
    why: '离 0.5 只差一点点，就近取进位之后跳进格距更大的下一档，指数分界的台阶看得见。',
  },
  {
    id: 'half-step',
    title: '刚过半格',
    input: '0.2035',
    rule: 'nearest',
    intent: 'plain',
    why: '夹在 0.1875 和 0.25 之间偏右，舍尾和就近取会给出不同答案。',
  },
  {
    id: 'tiny',
    title: '贴着零的小数',
    input: '0.010',
    rule: 'nearest',
    intent: 'near-zero',
    why: '比半个最小非正规数还近，最近的可存值就是零，适合讲非正规数那一段。',
  },
  {
    id: 'midpoint-b',
    title: '宽格式里的正中',
    input: '0.099609375',
    rule: 'nearest',
    intent: 'midpoint',
    home: 'B',
    why: 'B 档的格距更细，这个数在同一套十进制文本里正好落在 B 档两个可存值的正中，用来验证末位为偶不是只在 A 档成立。',
  },
  {
    id: 'negative-midpoint-b',
    title: '宽格式里的负中点',
    input: '-0.099609375',
    rule: 'nearest',
    intent: 'midpoint',
    home: 'B',
    why: '负数侧同样按末位为偶；换档后中点位置会变，这道题只在 B 档成立。',
  },
  {
    id: 'carry-negative',
    title: '负数跨档进位',
    input: '-0.49',
    rule: 'nearest',
    intent: 'carry',
    why: '负数也有一段指数分界，跨过去时格距同样会变，方向要跟着符号一起看。',
  },
  {
    id: 'too-big',
    title: '越过上界',
    input: '33.5',
    rule: 'nearest',
    intent: 'overflow',
    why: '比 A 档最大可存值还大，看看越界时三条规则怎么给。',
  },
  {
    id: 'negative-plain',
    title: '负数侧的普通小数',
    input: '-1.3',
    rule: 'nearest',
    intent: 'plain',
    why: '负数的舍尾和向上取方向正好和正数相反，用它做对照。',
  },
]

export interface ScenarioReading {
  n: NeighborInfo
  loLabel: string
  hiLabel: string
  exactLabel: string | null
  isMidpoint: boolean
  isNearZero: boolean
  isOverflow: boolean
  crossesExponent: boolean
  rulesDisagree: boolean
  loLastBit: 0 | 1
  hiLastBit: 0 | 1
  intentHolds: boolean
  intentNote: string
}

export function readScenario(fmt: FormatDef, demo: Demo, value: Ratio): ScenarioReading {
  const n = neighborsOfSafe(fmt, value)
  const isMidpoint =
    !n.exact && !n.overflow && !n.nearZero && cmp(n.distLo, n.distHi) === 0
  const isNearZero = n.nearZero && !n.overflow
  const isOverflow = n.overflow
  const picks = RULES.map((r) => codeLabel(roundChoice(fmt, value, r.id, n).chosen))
  const rulesDisagree = new Set(picks).size > 1
  const loLastBit = lastBit(n.lo)
  const hiLastBit = lastBit(n.hi)
  let intentHolds = true
  let intentNote = ''
  const homeMismatch = demo.home !== undefined && demo.home !== fmt.id
  if (demo.intent === 'midpoint' && !isMidpoint) {
    intentHolds = false
    intentNote = '这道演示原本靠"正中"才成立，换到当前档位后已经不在正中，题目条件随之改变。'
  }
  if (demo.intent === 'carry' && !n.crossesBoundary) {
    intentHolds = false
    intentNote = '这道演示原本盯着跨指数分界，当前档位下夹住它的两侧格距相同，跨档情节不成立。'
  }
  if (demo.intent === 'near-zero' && !isNearZero) {
    intentHolds = false
    intentNote = '这道演示原本贴着零，当前档位格子更细，它已经不算贴零了。'
  }
  if (demo.intent === 'overflow' && !isOverflow) {
    intentHolds = false
    intentNote = '这道演示原本越过上界，当前档位能装下它，越界情节不成立。'
  }
  if (homeMismatch && intentHolds) {
    intentHolds = false
    intentNote = `这道题是为另一档准备的；${fmt.name} 下它的条件不成立，答案已按当前档位重算。`
  }
  return {
    n,
    loLabel: codeLabel(n.lo),
    hiLabel: codeLabel(n.hi),
    exactLabel: n.exact ? codeLabel(n.exact) : null,
    isMidpoint,
    isNearZero,
    isOverflow,
    crossesExponent: n.crossesBoundary,
    rulesDisagree,
    loLastBit,
    hiLastBit,
    intentHolds,
    intentNote,
  }
}

function neighborsOfSafe(fmt: FormatDef, value: Ratio): NeighborInfo {
  // 由调用方保证 value 非零；零输入时用 zero 的对偶表示
  return neighborsOf(fmt, value)
}

import { neighborsOf } from './rounding'

export type QuestionKind = 'exact' | 'overflow' | 'near-zero' | 'midpoint' | 'closer'

export interface ExerciseQuestion {
  kind: QuestionKind
  prompt: string
  options: string[]
  answer: string
  reason: string
  /** 换档后这道题还成立吗 */
  formatNote: string
}

export function buildQuestion(
  fmt: FormatDef,
  demo: Demo,
  value: Ratio,
  reading: ScenarioReading,
): ExerciseQuestion {
  const rule = RULES.find((r) => r.id === demo.rule) ?? RULES[0]!
  const chosen = roundChoice(fmt, value, demo.rule, reading.n)
  const chosenLabel = codeLabel(chosen.chosen)

  if (reading.exactLabel) {
    return {
      kind: 'exact',
      prompt: `${demo.input} 在当前格式下落在哪个可存储值上？`,
      options: uniq([reading.exactLabel, reading.hiLabel, '这一档没有能存它的值']),
      answer: reading.exactLabel,
      reason: '输入本身就是这一档的格点，一格不差，直接对上。',
      formatNote: '',
    }
  }
  if (reading.isOverflow) {
    return {
      kind: 'overflow',
      prompt: `${demo.input} 已经超出最大可表示幅值。按"${rule.name}"，会记录成什么？`,
      options: uniq([reading.loLabel, chosenLabel, '不记录，判为越界']),
      answer: chosenLabel,
      reason: '越界时三条规则都落到同号最大可存储值上，不会凭空记录一个更大的数。',
      formatNote: '',
    }
  }
  if (reading.isNearZero) {
    return {
      kind: 'near-zero',
      prompt: `${demo.input} 离零非常近。夹住它的两侧分别是哪两个值？`,
      options: uniq([
        `${reading.loLabel} 和 ${reading.hiLabel}`,
        `${reading.hiLabel} 和 ${reading.hiLabel}`,
        `${reading.loLabel} 和 ${reading.loLabel}`,
      ]),
      answer: `${reading.loLabel} 和 ${reading.hiLabel}`,
      reason: '半个最小非正规数以内，最近的可存值是零，另一侧就是最小非正规数。',
      formatNote: '',
    }
  }
  if (reading.isMidpoint) {
    const evenLabel = reading.loLastBit === 0 ? reading.loLabel : reading.hiLabel
    return {
      kind: 'midpoint',
      prompt: `${demo.input} 正好落在两个可存值的正中。按"${rule.name}"，选哪一个？`,
      options: uniq([reading.loLabel, reading.hiLabel]),
      answer: evenLabel,
      reason: `正中时两侧一样近，按末位为偶：左侧末位 ${reading.loLastBit}，右侧末位 ${reading.hiLastBit}，取末位为 0 的那个。`,
      formatNote: '',
    }
  }
  return {
    kind: 'closer',
    prompt: `${demo.input} 被夹在 ${reading.loLabel} 和 ${reading.hiLabel} 之间。按"${rule.name}"，选哪一个？`,
    options: uniq([reading.loLabel, reading.hiLabel]),
    answer: chosenLabel,
    reason: `按${rule.name}：${chosen.reason}`,
    formatNote: '',
  }
}

function uniq(list: string[]): string[] {
  return Array.from(new Set(list))
}

export function ruleName(id: RuleId): string {
  return (RULES.find((r) => r.id === id) ?? RULES[0]!).name
}

export function ruleOf(id: RuleId): RuleDef {
  return RULES.find((r) => r.id === id) ?? RULES[0]!
}

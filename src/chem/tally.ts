import { parseFormula } from './parser'
import type {
  AtomMap,
  ElementContribution,
  ElementTally,
  EquationTerm,
  ReadonlyEquationState,
  Side,
  TallyResult,
} from './types'

export interface ParsedTerm {
  term: EquationTerm
  side: Side
  atoms: AtomMap
  parseOk: boolean
  errorMessage: string | null
  errorIndex: number | null
}

/** 预解析全部项；即使某项不完整也返回，右侧统计只累计有效部分 */
export function parseTerms(eq: ReadonlyEquationState): ParsedTerm[] {
  const result: ParsedTerm[] = []
  for (const side of ['left', 'right'] as Side[]) {
    for (const term of eq[side]) {
      const parsed = parseFormula(term.formula)
      result.push({
        term,
        side,
        atoms: parsed.atoms,
        parseOk: parsed.ok,
        errorMessage: parsed.error?.message ?? null,
        errorIndex: parsed.error?.index ?? null,
      })
    }
  }
  return result
}

/** 按元素首次出现的顺序收集全部元素 */
export function collectElements(parsed: ParsedTerm[]): string[] {
  const seen = new Set<string>()
  const ordered: string[] = []
  for (const pt of parsed) {
    for (const symbol of Object.keys(pt.atoms)) {
      if (!seen.has(symbol)) {
        seen.add(symbol)
        ordered.push(symbol)
      }
    }
  }
  return ordered
}

function buildContributions(
  parsed: ParsedTerm[],
  side: Side,
  element: string,
): { contribs: ElementContribution[]; total: number | null } {
  const contribs: ElementContribution[] = []
  let total = 0
  let incomplete = false
  for (const pt of parsed.filter((p) => p.side === side)) {
    const perMolecule = pt.atoms[element] ?? 0
    if (perMolecule === 0) continue
    const coefficient = pt.term.coefficient
    const subtotal = coefficient === null ? null : perMolecule * coefficient
    if (subtotal === null) incomplete = true
    else total += subtotal
    contribs.push({
      termId: pt.term.id,
      side,
      formula: pt.term.formula,
      perMolecule,
      coefficient,
      total: subtotal,
    })
  }
  return { contribs, total: incomplete ? null : total }
}

/** 按元素分别计算左右两栏总数，并保留每个参与项的明细供点击追溯 */
export function computeTally(eq: ReadonlyEquationState): TallyResult {
  const parsed = parseTerms(eq)
  const elements = collectElements(parsed)
  const rows: Record<string, ElementTally> = {}
  let hasIncomplete = false

  for (const pt of parsed) {
    if (!pt.parseOk || pt.term.coefficient === null) hasIncomplete = true
  }

  for (const element of elements) {
    const left = buildContributions(parsed, 'left', element)
    const right = buildContributions(parsed, 'right', element)
    if (left.total === null || right.total === null) hasIncomplete = true
    rows[element] = {
      element,
      leftTotal: left.total,
      rightTotal: right.total,
      balanced:
        left.total !== null && right.total !== null && left.total === right.total,
      leftContribs: left.contribs,
      rightContribs: right.contribs,
    }
  }

  const fullyBalanced =
    elements.length > 0 &&
    !hasIncomplete &&
    elements.every((el) => rows[el].balanced)

  return { elements, rows, fullyBalanced, hasIncomplete }
}

/** 已填系数的最大公约数；不足两项或有未填系数时返回 1 */
export function coefficientGcd(eq: ReadonlyEquationState): number {
  const values: number[] = []
  for (const side of ['left', 'right'] as Side[]) {
    for (const term of eq[side]) {
      if (term.coefficient !== null && term.coefficient > 0) values.push(term.coefficient)
    }
  }
  if (values.length === 0) return 1
  return values.reduce((g, v) => gcd(g, v))
}

export function gcd(a: number, b: number): number {
  let x = Math.abs(a)
  let y = Math.abs(b)
  while (y !== 0) {
    const t = x % y
    x = y
    y = t
  }
  return x
}

/** 把当前系数整体除以 g，返回约分后的新系数（未填项保持 null） */
export function reduceCoefficients(eq: ReadonlyEquationState, g: number): (number | null)[] {
  const out: (number | null)[] = []
  for (const side of ['left', 'right'] as Side[]) {
    for (const term of eq[side]) {
      out.push(term.coefficient === null ? null : term.coefficient / g)
    }
  }
  return out
}

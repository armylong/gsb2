import { Fraction, rref } from './fraction'
import { buildMatrix, flattenTerms } from './matrix'
import type { EquationTerm, ReadonlyEquationState } from './types'

export interface LockSpec {
  termId: string
  value: number
}

export type InfeasibleReason =
  | { kind: 'out-of-range'; termId: string; value: number; max: number }
  | { kind: 'inconsistent'; locks: LockSpec[] }
  | { kind: 'no-integer-in-range'; locks: LockSpec[] }

export interface Feasibility {
  feasible: boolean
  reason: InfeasibleReason | null
}

const DEFAULT_BUDGET = 300_000

function locksOf(eq: ReadonlyEquationState): LockSpec[] {
  const locks: LockSpec[] = []
  for (const side of ['left', 'right'] as const) {
    for (const term of eq[side]) {
      if (term.locked && term.coefficient !== null) {
        locks.push({ termId: term.id, value: term.coefficient })
      }
    }
  }
  return locks
}

/** 有理数层面的一致性：M·c = 0 是否存在满足锁定值的解（不考虑正整数/上限） */
function rationalConsistent(eq: ReadonlyEquationState, locks: LockSpec[]): boolean {
  const { matrix, flat } = buildMatrix(eq)
  if (matrix.length === 0) return true
  const cols = flat.length
  const lockedCols = new Set(
    locks
      .map((l) => flat.find((f) => f.termId === l.termId)?.index)
      .filter((c): c is number => c !== undefined),
  )
  // 增广矩阵 [M_free | b]：锁定列移到常数项 b = -Σ(锁定列贡献)，并从系数区清零
  const aug = matrix.map((row) => {
    const copy = row.map((cell, col) => (lockedCols.has(col) ? Fraction.ZERO : cell))
    copy.push(Fraction.ZERO)
    return copy
  })
  for (const lock of locks) {
    const col = flat.find((f) => f.termId === lock.termId)?.index
    if (col === undefined) return false
    for (let r = 0; r < aug.length; r++) {
      const contribution = matrix[r][col].mul(new Fraction(BigInt(lock.value), 1n))
      aug[r][cols] = aug[r][cols].sub(contribution)
    }
  }
  const work = aug.map((row) => [...row])
  rref(work)
  // 出现 0...0 | 非零 行即矛盾
  return !work.some((row) => {
    const leftAllZero = row.slice(0, cols).every((v) => v.isZero())
    return leftAllZero && !row[cols].isZero()
  })
}

interface SearchOptions {
  maxSolutions?: number
  budget?: number
}

interface SearchOutcome {
  solutions: number[][]
  truncated: boolean
  /** 预算内是否确认无解（truncated 为 true 时不能下结论） */
  provenInfeasible: boolean
}

/**
 * 在 [1, maxCoefficient] 内搜索正整数解。
 * 用元素行做前向检查剪枝：每固定一列就检查未决列能否把部分和补到 0。
 * 解按互质向量去重，因此返回的解彼此不只是倍数放大。
 */
function searchSolutions(eq: ReadonlyEquationState, locks: LockSpec[], options: SearchOptions = {}): SearchOutcome {
  const maxSolutions = options.maxSolutions ?? 2
  const budget = options.budget ?? DEFAULT_BUDGET
  const { matrix, flat } = buildMatrix(eq)
  const n = flat.length
  const max = eq.maxCoefficient
  const lockByCol = new Map<number, number>()
  for (const lock of locks) {
    const col = flat.find((f) => f.termId === lock.termId)?.index
    if (col !== undefined) lockByCol.set(col, lock.value)
  }

  // 矩阵元素来自原子计数，恒为整数；用整数运算避免浮点误差
  const rows = matrix.map((row) => row.map((f) => Number(f.num)))
  const order = Array.from({ length: n }, (_, c) => c).sort((a, b) => {
    // 锁定列先固定，其余按该列在矩阵中的非零元素个数（参与约束多的优先）
    const la = lockByCol.has(a) ? 0 : 1
    const lb = lockByCol.has(b) ? 0 : 1
    if (la !== lb) return la - lb
    const na = rows.reduce((acc, row) => acc + (row[a] !== 0 ? 1 : 0), 0)
    const nb = rows.reduce((acc, row) => acc + (row[b] !== 0 ? 1 : 0), 0)
    return nb - na
  })

  const current = new Array<number>(n).fill(0)
  const found: number[][] = []
  const seen = new Set<string>()
  let visited = 0
  let budgetExhausted = false

  const gcdOf = (vec: number[]) => {
    const g = (a: number, b: number): number => (b === 0 ? a : g(b, a % b))
    return vec.reduce((acc, v) => g(acc, v), 0)
  }

  const forwardCheck = (depth: number): boolean => {
    const remainingCols = order.slice(depth)
    for (let r = 0; r < rows.length; r++) {
      let partial = 0
      for (let k = 0; k < depth; k++) partial += rows[r][order[k]] * current[order[k]]
      const active = remainingCols.filter((c) => rows[r][c] !== 0)
      if (active.length === 0) {
        if (partial !== 0) return false
        continue
      }
      let minRem = 0
      let maxRem = 0
      for (const c of active) {
        const a = rows[r][c]
        const lo = lockByCol.get(c) ?? 1
        const hi = lockByCol.get(c) ?? max
        minRem += a > 0 ? a * lo : a * hi
        maxRem += a > 0 ? a * hi : a * lo
      }
      // 需要 partial + rem = 0，即 rem = -partial 必须落在可达区间
      if (-partial < minRem || -partial > maxRem) return false
    }
    return true
  }

  const dfs = (depth: number): boolean => {
    if (++visited > budget) {
      budgetExhausted = true
      return true // 停止搜索
    }
    if (depth === n) {
      // 校验全部元素行
      for (const row of rows) {
        let sum = 0
        for (let c = 0; c < n; c++) sum += row[c] * current[c]
        if (sum !== 0) return false
      }
      const g = gcdOf(current)
      const primitive = current.map((v) => v / g)
      const key = primitive.join(',')
      if (!seen.has(key)) {
        seen.add(key)
        found.push([...current])
      }
      return found.length >= maxSolutions
    }
    if (!forwardCheck(depth)) return false

    const col = order[depth]
    const lockedValue = lockByCol.get(col)
    if (lockedValue !== undefined) {
      current[col] = lockedValue
      dfs(depth + 1)
      return found.length >= maxSolutions || budgetExhausted
    }
    for (let v = 1; v <= max; v++) {
      current[col] = v
      if (dfs(depth + 1)) return true
    }
    current[col] = 0
    return false
  }

  dfs(0)
  return {
    solutions: found,
    truncated: budgetExhausted && found.length < maxSolutions,
    provenInfeasible: !budgetExhausted && found.length === 0,
  }
}

/** 综合判断当前锁定条件下是否有解 */
export function checkFeasibility(eq: ReadonlyEquationState): Feasibility {
  const locks = locksOf(eq)
  for (const lock of locks) {
    if (lock.value < 1 || lock.value > eq.maxCoefficient) {
      return {
        feasible: false,
        reason: { kind: 'out-of-range', termId: lock.termId, value: lock.value, max: eq.maxCoefficient },
      }
    }
  }
  if (!rationalConsistent(eq, locks)) {
    return { feasible: false, reason: { kind: 'inconsistent', locks } }
  }
  const outcome = searchSolutions(eq, locks, { maxSolutions: 1 })
  if (outcome.provenInfeasible) {
    return { feasible: false, reason: { kind: 'no-integer-in-range', locks } }
  }
  return { feasible: true, reason: null }
}

export interface ConflictResult {
  /** 造成冲突的最小锁定项集合（逐项删一遍，删掉后即可行） */
  conflicting: LockSpec[]
  reason: InfeasibleReason
}

/**
 * 找出造成无解的最小锁定集合：
 * 先逐个尝试移除单个锁；若单项移除都不可行，再贪心扩大集合直到可行为止。
 */
export function findConflictingLocks(
  eq: ReadonlyEquationState,
  reason: InfeasibleReason,
): ConflictResult {
  const locks = locksOf(eq)
  const withLocks = (active: LockSpec[]): ReadonlyEquationState => {
    const activeIds = new Set(active.map((l) => l.termId))
    const strip = (t: Readonly<EquationTerm>): EquationTerm => ({
      id: t.id,
      formula: t.formula,
      locked: activeIds.has(t.id),
      // 未锁定项交给搜索重新决定，避免旧系数干扰可行性判断
      coefficient: activeIds.has(t.id) ? t.coefficient : null,
    })
    return {
      id: eq.id,
      title: eq.title,
      maxCoefficient: eq.maxCoefficient,
      left: eq.left.map(strip),
      right: eq.right.map(strip),
    }
  }

  for (const lock of locks) {
    const rest = locks.filter((l) => l.termId !== lock.termId)
    if (checkFeasibility(withLocks(rest)).feasible) {
      return { conflicting: [lock], reason }
    }
  }

  // 单项移除都不可行：贪心扩大移除集合，直到剩余锁定重新可行
  const removed: LockSpec[] = []
  let active = [...locks]
  while (active.length > 0) {
    for (let i = 0; i < active.length; i++) {
      const trial = active.filter((_, idx) => idx !== i)
      if (checkFeasibility(withLocks(trial)).feasible) {
        removed.push(active[i])
        return { conflicting: removed, reason }
      }
    }
    // 本轮没有单项可解：先移除第一个锁，下一轮继续尝试
    removed.push(active[0])
    active = active.slice(1)
  }
  return { conflicting: locks, reason }
}

/** 求参考解（互质整数、落在系数上限内） */
export function findReferenceSolution(eq: ReadonlyEquationState): number[] | null {
  const outcome = searchSolutions(eq, locksOf(eq), { maxSolutions: 1 })
  return outcome.solutions[0] ?? null
}

/**
 * 找两组实际满足条件、且彼此不只是倍数放大的解。
 * 搜索按互质向量去重，所以两个结果的比值一定不全相同。
 */
export function findDistinctSolutions(
  eq: ReadonlyEquationState,
  budget = DEFAULT_BUDGET,
): { solutions: number[][]; truncated: boolean } {
  const outcome = searchSolutions(eq, locksOf(eq), { maxSolutions: 2, budget })
  return { solutions: outcome.solutions, truncated: outcome.truncated }
}

/** 供 UI 把向量映射回各项顺序 */
export function orderedTermIds(eq: ReadonlyEquationState): string[] {
  return flattenTerms(eq).map((f) => f.termId)
}

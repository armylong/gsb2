// 只在 4x4x4 的小尺寸内求解：把三张显示方向的目标影子编译成高度台 CSP，
// 枚举最多 MAX_SOLUTIONS 个摆法，并对无解做可定位的冲突诊断（局部证据 + 不可满足核）。
import {
  N,
  MAX_STACK,
  type Grid,
  type Heights,
  type Targets,
  type ViewCellRef,
  type ViewKey,
  cellKey,
  sameGrid,
} from './types'
import { VIEW_SPECS, projectViews, rToY } from './views'

export const MAX_SOLUTIONS = 24
const NODE_BUDGET = 400_000

export type Verdict = 'unsat' | 'unique' | 'multiple'

export interface ConflictEvidence {
  id: string
  /** 证据类型，用于 UI 图标/文案 */
  kind:
    | 'gravity-front'
    | 'gravity-side'
    | 'cross-bottom'
    | 'footprint-line'
    | 'coverage-empty'
    | 'unsat-core'
  title: string
  detail: string
  /** 可在三张目标图上高亮、可点击定位的具体格 */
  cells: ViewCellRef[]
}

export interface SolveReport {
  verdict: Verdict
  solutions: Heights[]
  /** 多解时用于 A/B 切换的两个方案下标（差异最大的一对） */
  pair: { a: number; b: number } | null
  /** A/B 两个方案不同的台面格 {x,z} */
  diffTiles: { x: number; z: number }[]
  evidence: ConflictEvidence[]
  /** 所有参与冲突的目标格 key，供网格红圈高亮 */
  conflictKeys: string[]
  exhausted: boolean
  nodes: number
}

interface Clause {
  id: string
  ref: ViewCellRef
  threshold: number // 需要某变量高度 >= threshold（threshold = y+1）
  options: number[] // 变量下标 i = x*N+z，其 hi >= threshold
}

interface CspProblem {
  lo: number[]
  hi: number[]
  clauses: Clause[]
}

const idx = (x: number, z: number): number => x * N + z
const unidx = (i: number): { x: number; z: number } => ({ x: Math.floor(i / N), z: i % N })

/** 把显示目标翻译成世界坐标布尔图 f[y][x] / s[y][z] / t[z][x] */
function toWorld(targets: Targets) {
  const f: Grid = Array.from({ length: N }, () => Array<boolean>(N).fill(false))
  const s: Grid = Array.from({ length: N }, () => Array<boolean>(N).fill(false))
  const t: Grid = Array.from({ length: N }, () => Array<boolean>(N).fill(false))
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const y = rToY(r)
      if (targets.front[r][c]) f[y][c] = true
      if (targets.side[r][c]) s[y][N - 1 - c] = true
      if (targets.top[r][c]) t[r][c] = true // 顶视显示行 r 即 z
    }
  }
  return { f, s, t }
}

/** 编译完整 CSP（activeKeys 用于不可满足核：只保留这些目标格产生的约束） */
function buildProblem(targets: Targets, activeKeys?: Set<string>): CspProblem {
  const { f, s, t } = toWorld(targets)
  const lo = new Array<number>(N * N).fill(0)
  const hi = new Array<number>(N * N).fill(MAX_STACK)
  const clauses: Clause[] = []

  const active = (ref: ViewCellRef): boolean => !activeKeys || activeKeys.has(cellKey(ref))

  // 第一遍：所有“界”约束（顶视占用/空缺、各视图空层），先把每个变量的 [lo,hi] 定死
  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      const ref: ViewCellRef = { view: 'top', r: z, c: x }
      if (!active(ref)) continue
      const i = idx(x, z)
      if (t[z][x]) lo[i] = Math.max(lo[i], 1)
      else hi[i] = 0
    }
  }

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const ref: ViewCellRef = { view: 'front', r: N - 1 - y, c: x }
      if (!active(ref)) continue
      if (!f[y][x]) {
        for (let z = 0; z < N; z++) hi[idx(x, z)] = Math.min(hi[idx(x, z)], y)
      }
    }
  }

  for (let y = 0; y < N; y++) {
    for (let z = 0; z < N; z++) {
      const ref: ViewCellRef = { view: 'side', r: N - 1 - y, c: N - 1 - z }
      if (!active(ref)) continue
      if (!s[y][z]) {
        for (let x = 0; x < N; x++) hi[idx(x, z)] = Math.min(hi[idx(x, z)], y)
      }
    }
  }

  // 第二遍：所有“存在覆盖”子句，候选只取最终 hi 仍能达到阈值的变量
  const addClause = (clause: Clause) => {
    clauses.push(clause)
  }

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (!f[y][x]) continue
      const ref: ViewCellRef = { view: 'front', r: N - 1 - y, c: x }
      if (!active(ref)) continue
      const options: number[] = []
      for (let z = 0; z < N; z++) if (hi[idx(x, z)] >= y + 1) options.push(idx(x, z))
      addClause({ id: `F-${y}-${x}`, ref, threshold: y + 1, options })
    }
  }

  for (let y = 0; y < N; y++) {
    for (let z = 0; z < N; z++) {
      if (!s[y][z]) continue
      const ref: ViewCellRef = { view: 'side', r: N - 1 - y, c: N - 1 - z }
      if (!active(ref)) continue
      const options: number[] = []
      for (let x = 0; x < N; x++) if (hi[idx(x, z)] >= y + 1) options.push(idx(x, z))
      addClause({ id: `S-${y}-${z}`, ref, threshold: y + 1, options })
    }
  }

  // 单子句传播：某覆盖要求只有一个候选柱时，强制该柱达到阈值
  let changed = true
  while (changed) {
    changed = false
    for (const cl of clauses) {
      if (cl.options.length === 1) {
        const v = cl.options[0]
        if (lo[v] < cl.threshold) {
          lo[v] = cl.threshold
          changed = true
        }
      }
    }
  }

  return { lo, hi, clauses }
}

interface SearchResult {
  solutions: Heights[]
  nodes: number
  budgetHit: boolean
  domainContradiction: boolean
  emptyClause: boolean
}

function solveProblem(problem: CspProblem, limit: number): SearchResult {
  const { lo, hi, clauses } = problem
  const solutions: Heights[] = []
  let nodes = 0
  let budgetHit = false
  let domainContradiction = false
  let emptyClause = false

  for (let i = 0; i < N * N; i++) {
    if (lo[i] > hi[i]) {
      domainContradiction = true
      return { solutions, nodes, budgetHit, domainContradiction, emptyClause }
    }
  }
  for (const cl of clauses) {
    if (cl.options.length === 0) {
      emptyClause = true
      return { solutions, nodes, budgetHit, domainContradiction, emptyClause }
    }
  }

  const values = new Array<number>(N * N).fill(-1)

  /** 前向检查：每条覆盖子句是否仍有可能被满足 */
  function feasiblePartial(): boolean {
    for (const cl of clauses) {
      let possible = false
      for (const v of cl.options) {
        if (values[v] === -1) {
          if (hi[v] >= cl.threshold) {
            possible = true
            break
          }
        } else if (values[v] >= cl.threshold) {
          possible = true
          break
        }
      }
      if (!possible) return false
    }
    return true
  }

  function dfs(assignedCount: number): void {
    if (solutions.length >= limit || budgetHit) return
    nodes++
    if (nodes > NODE_BUDGET) {
      budgetHit = true
      return
    }
    if (!feasiblePartial()) return

    if (assignedCount === N * N) {
      const h: Heights = Array.from({ length: N }, () => Array<number>(N).fill(0))
      for (let i = 0; i < N * N; i++) {
        const { x, z } = unidx(i)
        h[x][z] = values[i]
      }
      solutions.push(h)
      return
    }

    // MRV：选当前可用值域最小的未分配变量
    let best = -1
    let bestSize = Infinity
    for (let i = 0; i < N * N; i++) {
      if (values[i] !== -1) continue
      const size = hi[i] - lo[i] + 1
      if (size < bestSize) {
        bestSize = size
        best = i
        if (size === 1) break
      }
    }
    if (best === -1) return

    for (let v = lo[best]; v <= hi[best]; v++) {
      values[best] = v
      dfs(assignedCount + 1)
      values[best] = -1
      if (solutions.length >= limit || budgetHit) return
    }
  }

  dfs(0)
  return { solutions, nodes, budgetHit, domainContradiction, emptyClause }
}

/** 解一组目标，最多取 MAX_SOLUTIONS 个 */
export function solveTargets(targets: Targets, limit: number = MAX_SOLUTIONS): SearchResult & { problem: CspProblem } {
  const problem = buildProblem(targets)
  const res = solveProblem(problem, limit)
  return { ...res, problem }
}

// ---------------------------------------------------------------------------
// 无解诊断：先给课堂上最容易看懂的局部证据，再用删除法求不可满足核兜底
// ---------------------------------------------------------------------------

const refOf = (view: ViewCellRef['view'], r: number, c: number): ViewCellRef => ({ view, r, c })

/** 视图自身的“重力一致性”：某层有影时，紧下面一层同列必须有影 */
function checkGravity(targets: Targets): ConflictEvidence[] {
  const out: ConflictEvidence[] = []
  for (const view of ['front', 'side'] as const) {
    const g = targets[view]
    for (let r = 0; r < N - 1; r++) {
      for (let c = 0; c < N; c++) {
        if (g[r][c] && !g[r + 1][c]) {
          const upperY = rToY(r)
          out.push({
            id: `gravity-${view}-${r}-${c}`,
            kind: view === 'front' ? 'gravity-front' : 'gravity-side',
            title: `${VIEW_SPECS[view].name}第 ${c + 1} 列：上层有影子、正下方一层是空的`,
            detail:
              `图中该列第 ${upperY + 1} 层（显示第 ${r + 1} 行）有投影，但紧挨着的第 ${upperY} 层（下一行）没有投影。` +
              `积木只能从地面一层层叠上来，第 ${upperY + 1} 层的方块下面一定有第 ${upperY} 层方块，` +
              `所以同列下一层不可能为空——这两格互相矛盾。`,
            cells: [refOf(view, r, c), refOf(view, r + 1, c)],
          })
        }
      }
    }
  }
  return out
}

/** 顶视有格 => 正/侧视地面层对应格必须有影 */
function checkCrossBottom(targets: Targets): ConflictEvidence[] {
  const out: ConflictEvidence[] = []
  const top = targets.top
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (!top[r][c]) continue
      const x = c
      const z = r
      // 正视图地面层显示行 r=3，列 x=c
      if (!targets.front[N - 1][x]) {
        out.push({
          id: `cross-front-bottom-${r}-${c}`,
          kind: 'cross-bottom',
          title: `顶视 (后→前第 ${r + 1} 行, 左→右第 ${c + 1} 列) 有积木，但正视图同列地面层无影子`,
          detail:
            `顶视这一格对应台面位置 x=${x}、z=${z}，只要这里有积木，至少是第 1 层，` +
            `它一定会在正视图第 ${x + 1} 列最底行投下影子。目标正视图该格却是空的，` +
            `于是“顶视要它存在”和“正视图说这一列地面没有任何积木”直接冲突。`,
          cells: [refOf('top', r, c), refOf('front', N - 1, x)],
        })
      }
      // 侧视图地面层：世界 z=r -> 显示列 cSide = 3-z
      const cSide = N - 1 - z
      if (!targets.side[N - 1][cSide]) {
        out.push({
          id: `cross-side-bottom-${r}-${c}`,
          kind: 'cross-bottom',
          title: `顶视该格有积木，但侧视图对应纵深列的地面层无影子`,
          detail:
            `顶视格对应 z=${z}（侧视图中是“${VIEW_SPECS.side.colLabels[cSide]}”一列）。` +
            `该位置的积木至少占第 1 层，必然在右侧视图最底行、该列投下影子；目标侧视图对应格为空，构成跨图矛盾。`,
          cells: [refOf('top', r, c), refOf('side', N - 1, cSide)],
        })
      }
    }
  }
  return out
}

/** 某方向一列有投影，但顶视对应整列（x 或 z 线）全空 */
function checkFootprintLine(targets: Targets): ConflictEvidence[] {
  const out: ConflictEvidence[] = []
  const top = targets.top

  for (let x = 0; x < N; x++) {
    const frontColCells: ViewCellRef[] = []
    let any = false
    for (let r = 0; r < N; r++) if (targets.front[r][x]) { any = true; frontColCells.push(refOf('front', r, x)) }
    if (!any) continue
    const topLineCells: ViewCellRef[] = []
    let topAny = false
    for (let z = 0; z < N; z++) {
      topLineCells.push(refOf('top', z, x))
      if (top[z][x]) topAny = true
    }
    if (!topAny) {
      out.push({
        id: `foot-front-${x}`,
        kind: 'footprint-line',
        title: `正视图第 ${x + 1} 列有影子，但顶视图第 ${x + 1} 列整列没有任何积木`,
        detail:
          `正视图这一列（x=${x}）的影子只能由台面上 x=${x} 的四根纵深格之一投出；` +
          `顶视图中 x=${x} 的四个位置全空，意味着这一列根本没有积木，影子无从产生。`,
        cells: [...frontColCells, ...topLineCells],
      })
    }
  }

  for (let cSide = 0; cSide < N; cSide++) {
    const z = N - 1 - cSide
    const sideColCells: ViewCellRef[] = []
    let any = false
    for (let r = 0; r < N; r++) if (targets.side[r][cSide]) { any = true; sideColCells.push(refOf('side', r, cSide)) }
    if (!any) continue
    const topLineCells: ViewCellRef[] = []
    let topAny = false
    for (let x = 0; x < N; x++) {
      topLineCells.push(refOf('top', z, x))
      if (top[z][x]) topAny = true
    }
    if (!topAny) {
      out.push({
        id: `foot-side-${cSide}`,
        kind: 'footprint-line',
        title: `侧视图“${VIEW_SPECS.side.colLabels[cSide]}”一列有影子，但顶视图该纵深整行没有积木`,
        detail:
          `侧视图这一列对应 z=${z} 的整排台面格；影子只能由 z=${z} 这一排的某根柱子投出，` +
          `而顶视图 z=${z} 这一行四格全空，两边无法同时成立。`,
        cells: [...sideColCells, ...topLineCells],
      })
    }
  }
  return out
}

/** 覆盖候选为空：某个目标影格在所有受其它目标格限制后的台位上都无法达到所需高度。
 *  多个这样的格合并为一张证据卡，避免满屏重复卡片；每个格仍可单独点击定位。 */
function checkCoverageEmpty(problem: CspProblem): ConflictEvidence[] {
  const emptyClauses = problem.clauses.filter((cl) => cl.options.length === 0)
  if (emptyClauses.length === 0) return []
  const cells: ViewCellRef[] = []
  const seen = new Set<string>()
  for (const cl of emptyClauses) {
    const k = cellKey(cl.ref)
    if (!seen.has(k)) {
      seen.add(k)
      cells.push(cl.ref)
    }
  }
  const byView = new Map<string, number>()
  for (const cl of emptyClauses) byView.set(cl.ref.view, (byView.get(cl.ref.view) ?? 0) + 1)
  const where = [...byView.entries()].map(([v, n]) => `${VIEW_SPECS[v as ViewKey].name} ${n} 格`).join('、')
  return [
    {
      id: 'coverage-empty-merged',
      kind: 'coverage-empty',
      title: `${emptyClauses.length} 个目标影格在现有限制下没有任何台面位置能投出（${where}）`,
      detail:
        '这些格要求某处至少叠到对应层数，但把顶视占用与各视图空层上限全部计入后，' +
        '沿其投影线的所有台位高度上限都不足。常见原因是同方向“上层有影、下层/地面空”或顶视整线空缺；' +
        '点击下方格号可在三张图与 3D 中逐格核对投影线。',
      cells,
    },
  ]
}

/** 删除法求不可满足核：逐个去掉目标格约束，一旦可解就永久删除，最后剩下的就是冲突核 */
function unsatCoreKeys(targets: Targets): string[] {
  const allKeys: string[] = []
  for (const view of ['front', 'side', 'top'] as const) {
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) allKeys.push(cellKey({ view, r, c }))
  }
  const active = new Set<string>(allKeys)
  const sat = (keys: Set<string>): boolean => {
    const p = buildProblem(targets, keys)
    const r = solveProblem(p, 1)
    return r.solutions.length > 0
  }
  // 若全集可解则不该调用
  for (const key of allKeys) {
    active.delete(key)
    if (sat(active)) {
      // 删掉它之后可解 => 该格是冲突必需的，放回来
      active.add(key)
    }
    // 否则保持删除（它不属于最小冲突核）
  }
  return [...active]
}

function buildEvidence(targets: Targets, problem: CspProblem, search: SearchResult): ConflictEvidence[] {
  const local = [
    ...checkGravity(targets),
    ...checkCrossBottom(targets),
    ...checkFootprintLine(targets),
    ...checkCoverageEmpty(problem),
  ]
  // 去重（按 id）
  const seen = new Set<string>()
  const evidence = local.filter((e) => {
    if (seen.has(e.id)) return false
    seen.add(e.id)
    return true
  })

  if (evidence.length === 0) {
    // 局部检查没给出故事时，用不可满足核生成定位证据
    const core = unsatCoreKeys(targets)
    if (core.length > 0) {
      const cells = core.map((k) => {
        const [view, r, c] = k.split(':')
        return { view: view as ViewCellRef['view'], r: Number(r), c: Number(c) }
      })
      evidence.push({
        id: 'unsat-core',
        kind: 'unsat-core',
        title: `以下 ${core.length} 个目标格的约束组合无法同时满足`,
        detail:
          '求解器逐个放开目标格做过检验：保留这些格子时不存在任何摆法，放开其中任意一个组合才可能成立。' +
          '它们构成一处可定位的冲突核——点击下方格号或图中红圈可逐格查看投影线。',
        cells,
      })
    }
  }
  return evidence
}

/** 两方案差异台格 */
export function diffTilesBetween(a: Heights, b: Heights): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = []
  for (let x = 0; x < N; x++) for (let z = 0; z < N; z++) if (a[x][z] !== b[x][z]) out.push({ x, z })
  return out
}

/** 主入口：对三张完整目标影子给出 verdict 与证据/方案 */
export function evaluateTargets(targets: Targets): SolveReport {
  const { problem, ...search } = solveTargets(targets, MAX_SOLUTIONS)
  const base: SolveReport = {
    verdict: 'unsat',
    solutions: [],
    pair: null,
    diffTiles: [],
    evidence: [],
    conflictKeys: [],
    exhausted: !search.budgetHit,
    nodes: search.nodes,
  }

  if (search.solutions.length === 0) {
    base.verdict = 'unsat'
    base.evidence = buildEvidence(targets, problem, search)
    base.conflictKeys = [...new Set(base.evidence.flatMap((e) => e.cells.map(cellKey)))]
    return base
  }

  if (search.solutions.length === 1 && !search.budgetHit) {
    base.verdict = 'unique'
    base.solutions = search.solutions
    return base
  }

  // 至少两种（或预算用尽但已拿到 >=2 个）
  base.verdict = 'multiple'
  base.solutions = search.solutions
  // 选汉明差异最大的一对用于 A/B 切换展示
  let bestA = 0
  let bestB = 1
  let bestDist = -1
  const sols = search.solutions
  for (let i = 0; i < sols.length; i++) {
    for (let j = i + 1; j < sols.length; j++) {
      const d = diffTilesBetween(sols[i], sols[j]).length
      if (d > bestDist) {
        bestDist = d
        bestA = i
        bestB = j
      }
    }
  }
  base.pair = { a: bestA, b: bestB }
  base.diffTiles = diffTilesBetween(sols[bestA], sols[bestB])
  return base
}

/** 便捷：判断某个高度台是否严格满足三张目标（用于测试与“载入方案”校验） */
export function satisfiesTargets(h: Heights, targets: Targets): boolean {
  const actual = projectViews(h)
  return sameGrid(actual.front, targets.front) && sameGrid(actual.side, targets.side) && sameGrid(actual.top, targets.top)
}

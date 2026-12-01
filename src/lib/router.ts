import type {
  Blocker,
  ClosureDef,
  CompareReport,
  CompareSegment,
  Conditions,
  DetourReason,
  LegResult,
  RelaxOption,
  RouteResult,
  RouteStep,
  StreetGraph,
  UnreachableStop,
} from './types'

export interface PlanRequest {
  graph: StreetGraph
  closures: ClosureDef[]
  conditions: Conditions
  start: string
  stops: string[]
  /** 续算时用于让"第一处到不了的站"的下标与整段行程对齐 */
  indexOffset?: number
}

interface Traversal {
  edgeId: string
  from: string
  to: string
  forward: boolean
}

interface BlockInfo {
  kind: Blocker['kind']
  constraintId?: string
  label: string
}

interface SearchResult {
  found: boolean
  distance: number
  stepsList: RouteStep[]
  nodeIds: string[]
}

export function conditionsWith(
  conditions: Conditions,
  closures: ClosureDef[],
  relaxId?: string,
): Conditions {
  const next: Conditions = {
    avoidSteps: relaxId === 'avoidSteps' ? false : conditions.avoidSteps,
    closures: { ...conditions.closures },
  }
  for (const c of closures) {
    if (relaxId === c.id) next.closures[c.id] = false
  }
  return next
}

function nodeMap(graph: StreetGraph): Map<string, string> {
  return new Map(graph.nodes.map((n) => [n.id, n.name]))
}

function traversalBlockers(
  graph: StreetGraph,
  closures: ClosureDef[],
  conditions: Conditions,
  t: Traversal,
): BlockInfo[] {
  const edge = graph.edges.find((e) => e.id === t.edgeId)
  if (!edge) return []
  const blockers: BlockInfo[] = []

  if (edge.steps && conditions.avoidSteps) {
    blockers.push({ kind: 'steps', constraintId: 'avoidSteps', label: '避开台阶' })
  }

  if (edge.oneway === 'forward' && !t.forward) {
    blockers.push({ kind: 'oneway', label: `单行: 只能 ${edge.from}→${edge.to}` })
  }
  if (edge.oneway === 'backward' && t.forward) {
    blockers.push({ kind: 'oneway', label: `单行: 只能 ${edge.to}→${edge.from}` })
  }

  for (const c of closures) {
    if (c.edgeId !== edge.id || !conditions.closures[c.id]) continue
    const blocked =
      c.side === 'both' || (c.side === 'forward' && t.forward) || (c.side === 'backward' && !t.forward)
    if (blocked) blockers.push({ kind: 'closure', constraintId: c.id, label: c.label })
  }

  return blockers
}

function allowed(
  graph: StreetGraph,
  closures: ClosureDef[],
  conditions: Conditions,
  t: Traversal,
  ignoreOneway = false,
): boolean {
  return traversalBlockers(graph, closures, conditions, t).filter(
    (b) => !(ignoreOneway && b.kind === 'oneway'),
  ).length === 0
}

function findEdge(graph: StreetGraph, id: string) {
  return graph.edges.find((e) => e.id === id)
}

/** 无堆 O(V²) Dijkstra: 节点规模很小, 便于稳定复现路径. */
function shortestPath(
  graph: StreetGraph,
  closures: ClosureDef[],
  conditions: Conditions,
  start: string,
  goal: string,
  ignoreOneway = false,
): SearchResult {
  const nodeIds = graph.nodes.map((n) => n.id)
  const dist = new Map<string, number>(nodeIds.map((id) => [id, Infinity]))
  const prev = new Map<string, { node: string; traversal: Traversal }>()
  const visited = new Set<string>()
  dist.set(start, 0)

  while (visited.size < nodeIds.length) {
    let current: string | undefined
    let best = Infinity
    for (const id of nodeIds) {
      if (visited.has(id)) continue
      const d = dist.get(id)!
      if (d < best) {
        best = d
        current = id
      }
    }
    if (current === undefined || !Number.isFinite(best)) break
    if (current === goal) break
    visited.add(current)

    for (const edge of graph.edges) {
      let t: Traversal | undefined
      if (edge.from === current) t = { edgeId: edge.id, from: edge.from, to: edge.to, forward: true }
      else if (edge.to === current) t = { edgeId: edge.id, from: edge.to, to: edge.from, forward: false }
      if (!t) continue
      if (!allowed(graph, closures, conditions, t, ignoreOneway)) continue
      const next = t.to
      const candidate = best + edge.lengthM
      if (candidate < (dist.get(next) ?? Infinity)) {
        dist.set(next, candidate)
        prev.set(next, { node: current, traversal: t })
      }
    }
  }

  if (!Number.isFinite(dist.get(goal) ?? Infinity)) {
    return { found: false, distance: Infinity, stepsList: [], nodeIds: [] }
  }

  const rev: Traversal[] = []
  let cursor = goal
  const guard = new Set<string>()
  while (cursor !== start) {
    const step = prev.get(cursor)
    if (!step || guard.has(cursor)) {
      return { found: false, distance: Infinity, stepsList: [], nodeIds: [] }
    }
    guard.add(cursor)
    rev.push(step.traversal)
    cursor = step.node
  }
  rev.reverse()

  const stepsList: RouteStep[] = rev.map((t) => {
    const edge = findEdge(graph, t.edgeId)!
    return {
      edgeId: edge.id,
      from: t.forward ? edge.from : edge.to,
      to: t.forward ? edge.to : edge.from,
      forward: t.forward,
      street: edge.street,
      lengthM: edge.lengthM,
      steps: Boolean(edge.steps),
    }
  })

  const pathNodeIds = [start, ...stepsList.map((s) => s.to)]
  return {
    found: true,
    distance: dist.get(goal)!,
    stepsList,
    nodeIds: pathNodeIds,
  }
}

/** 从起点出发、在所有生效限制下能到达的节点集合 */
function reachableSet(
  graph: StreetGraph,
  closures: ClosureDef[],
  conditions: Conditions,
  start: string,
): Set<string> {
  const seen = new Set<string>([start])
  const queue = [start]
  while (queue.length) {
    const current = queue.shift()!
    for (const edge of graph.edges) {
      let t: Traversal | undefined
      if (edge.from === current) t = { edgeId: edge.id, from: edge.from, to: edge.to, forward: true }
      else if (edge.to === current) t = { edgeId: edge.id, from: edge.to, to: edge.from, forward: false }
      if (!t) continue
      if (!allowed(graph, closures, conditions, t)) continue
      if (!seen.has(t.to)) {
        seen.add(t.to)
        queue.push(t.to)
      }
    }
  }
  return seen
}

function activeConstraints(closures: ClosureDef[], conditions: Conditions): { id: string; label: string }[] {
  const list: { id: string; label: string }[] = []
  if (conditions.avoidSteps) list.push({ id: 'avoidSteps', label: '避开台阶' })
  for (const c of closures) {
    if (conditions.closures[c.id]) list.push({ id: c.id, label: c.label })
  }
  return list
}

/**
 * 找出"前沿"限制: 从起点已经能走到某条边的入口, 但这条边的通行方向被某项限制挡住.
 * 这样报出来的是真正把路线切断的限制, 而不是整张图里随便一条被封的路.
 */
function frontierBlockers(
  graph: StreetGraph,
  closures: ClosureDef[],
  conditions: Conditions,
  start: string,
  goal: string,
): Blocker[] {
  const reachable = reachableSet(graph, closures, conditions, start)
  const nameOf = nodeMap(graph)
  const found: Blocker[] = []
  const dedupe = new Set<string>()

  const push = (b: Blocker) => {
    const key = `${b.kind}|${b.edgeId ?? ''}|${b.constraintId ?? ''}|${b.message}`
    if (dedupe.has(key)) return
    dedupe.add(key)
    found.push(b)
  }

  for (const edge of graph.edges) {
    for (const forward of [true, false]) {
      const t: Traversal = {
        edgeId: edge.id,
        from: forward ? edge.from : edge.to,
        to: forward ? edge.to : edge.from,
        forward,
      }
      if (allowed(graph, closures, conditions, t)) continue
      if (!reachable.has(t.from)) continue
      if (reachable.has(t.to)) continue
      const blockers = traversalBlockers(graph, closures, conditions, t)
      for (const b of blockers) {
        if (b.kind === 'oneway') {
          push({
            kind: 'oneway',
            edgeId: edge.id,
            street: edge.street,
            message: `${edge.street} (${nameOf.get(edge.from)} → ${nameOf.get(edge.to)}) 只允许单向通行, 无法从 ${nameOf.get(t.from)} 走向 ${nameOf.get(t.to)}`,
          })
        } else if (b.kind === 'steps') {
          push({
            kind: 'steps',
            edgeId: edge.id,
            street: edge.street,
            constraintId: 'avoidSteps',
            message: `${edge.street} (${nameOf.get(edge.from)}—${nameOf.get(edge.to)}) 有台阶, 当前要求避开台阶`,
          })
        } else {
          push({
            kind: 'closure',
            edgeId: edge.id,
            street: edge.street,
            constraintId: b.constraintId,
            message: `${edge.street} (${nameOf.get(t.from)} → ${nameOf.get(t.to)}) 被「${b.label}」封闭`,
          })
        }
      }
    }
  }

  if (found.length === 0) {
    push({
      kind: 'disconnected',
      message: `在现有街巷连通关系下, ${nameOf.get(goal) ?? goal} 与 ${nameOf.get(start) ?? start} 之间没有可通行路径`,
    })
  }

  return found
}

function buildDetours(
  graph: StreetGraph,
  closures: ClosureDef[],
  conditions: Conditions,
  ideal: SearchResult,
): DetourReason[] {
  if (!ideal.found) return []
  const nameOf = nodeMap(graph)
  const reasons: DetourReason[] = []
  for (const step of ideal.stepsList) {
    const t: Traversal = {
      edgeId: step.edgeId,
      from: step.from,
      to: step.to,
      forward: step.forward,
    }
    if (allowed(graph, closures, conditions, t)) continue
    const blockers = traversalBlockers(graph, closures, conditions, t)
    for (const b of blockers) {
      if (b.kind === 'disconnected') continue
      const fromName = nameOf.get(step.from) ?? step.from
      const toName = nameOf.get(step.to) ?? step.to
      const reason =
        b.kind === 'steps'
          ? `理想路线要经过 ${step.street} 的台阶, 但当前要求避开台阶`
          : b.kind === 'oneway'
            ? `理想路线会沿 ${step.street} 从 ${fromName} 走向 ${toName}, 但该段是单行, 只能反向走, 因此改道`
            : `理想路线要沿 ${step.street} 从 ${fromName} 走向 ${toName}, 该方向被「${b.label}」封闭`
      reasons.push({
        edgeId: step.edgeId,
        street: step.street,
        fromName,
        toName,
        kind: b.kind,
        reason,
      })
    }
  }
  return reasons
}

function buildChecks(
  graph: StreetGraph,
  closures: ClosureDef[],
  conditions: Conditions,
  stepsList: RouteStep[],
): string[] {
  const checks: string[] = []
  const nameOf = nodeMap(graph)
  const stepsM = stepsList.filter((s) => s.steps).reduce((sum, s) => sum + s.lengthM, 0)

  if (conditions.avoidSteps) {
    checks.push(
      stepsM === 0
        ? '避开台阶: 本段全程 0 m 台阶, 已满足'
        : `避开台阶: 本段仍有 ${stepsM} m 台阶 (异常)`,
    )
  } else if (stepsM > 0) {
    const streets = [...new Set(stepsList.filter((s) => s.steps).map((s) => s.street))]
    checks.push(`台阶: 本段经过 ${streets.join('、')} 共 ${stepsM} m 台阶, 当前未要求避开`)
  } else {
    checks.push('台阶: 本段无台阶')
  }

  for (const c of closures) {
    const edge = findEdge(graph, c.edgeId)
    if (!edge) continue
    const closed = Boolean(conditions.closures[c.id])
    const used = stepsList.filter((s) => s.edgeId === c.edgeId)
    if (!closed) {
      if (used.length) {
        checks.push(
          `「${c.label}」未启用, 本段正常经过 ${edge.street} (${nameOf.get(edge.from)}—${nameOf.get(edge.to)})`,
        )
      }
      continue
    }
    if (used.length) {
      const sideText =
        c.side === 'both'
          ? '双向封闭'
          : c.side === 'forward'
            ? `只封 ${nameOf.get(edge.from)} → ${nameOf.get(edge.to)}`
            : `只封 ${nameOf.get(edge.to)} → ${nameOf.get(edge.from)}`
      checks.push(`「${c.label}」已启用 (${sideText}), 本段按仍可通行的一侧通过`)
    } else {
      checks.push(`「${c.label}」已启用, 本段已避开受封路段`)
    }
  }

  const oneways = new Map<string, RouteStep>()
  for (const s of stepsList) {
    const edge = findEdge(graph, s.edgeId)
    if (edge?.oneway) oneways.set(edge.id, s)
  }
  for (const [edgeId] of oneways) {
    const edge = findEdge(graph, edgeId)!
    const allowedText =
      edge.oneway === 'forward'
        ? `${nameOf.get(edge.from)} → ${nameOf.get(edge.to)}`
        : `${nameOf.get(edge.to)} → ${nameOf.get(edge.from)}`
    checks.push(`单行: ${edge.street} 只允许 ${allowedText}, 本段正是按该方向通行`)
  }

  return checks
}

function relabelBlockers(
  graph: StreetGraph,
  closures: ClosureDef[],
  start: string,
  goal: string,
  raw: Blocker[],
): Blocker[] {
  // frontierBlockers 已给出可读文案, 这里只补充缺失的街巷名
  const nameOf = nodeMap(graph)
  return raw.map((b) => {
    if (b.street || b.kind === 'disconnected') return b
    const edge = b.edgeId ? findEdge(graph, b.edgeId) : undefined
    if (!edge) {
      return { ...b, message: `${nameOf.get(goal) ?? goal} 无法从 ${nameOf.get(start) ?? start} 到达` }
    }
    const label =
      b.kind === 'steps'
        ? '台阶'
        : b.constraintId
          ? closures.find((c) => c.id === b.constraintId)?.label ?? '封路'
          : '单行'
    return {
      ...b,
      street: edge.street,
      message: b.message || `${edge.street} 的${label}限制挡住了去 ${nameOf.get(goal) ?? goal} 的路`,
    }
  })
}

function buildRelaxations(
  graph: StreetGraph,
  closures: ClosureDef[],
  conditions: Conditions,
  start: string,
  goal: string,
): RelaxOption[] {
  return activeConstraints(closures, conditions).map((c) => {
    const relaxed = conditionsWith(conditions, closures, c.id)
    const trial = shortestPath(graph, closures, relaxed, start, goal)
    return {
      id: c.id,
      label: c.label,
      helps: trial.found,
      trialDistanceM: trial.found ? trial.distance : undefined,
    }
  })
}

function planLeg(
  graph: StreetGraph,
  closures: ClosureDef[],
  conditions: Conditions,
  from: string,
  to: string,
): LegResult {
  // 完全无限制 (仅保留单行等物理约束) 的理想距离: 关闭所有条件
  const unrestrictedConditions: Conditions = {
    avoidSteps: false,
    closures: Object.fromEntries(closures.map((c) => [c.id, false])),
  }
  const idealUnrestricted = shortestPath(graph, closures, unrestrictedConditions, from, to)
  // 用来解释绕行的"物理最短"路线: 连单行也先忽略, 才能说明为什么单行也导致绕路
  const physicalIdeal = shortestPath(graph, closures, unrestrictedConditions, from, to, true)
  const actual = shortestPath(graph, closures, conditions, from, to)

  if (!actual.found) {
    const blockers = relabelBlockers(
      graph,
      closures,
      from,
      to,
      frontierBlockers(graph, closures, conditions, from, to),
    )
    return {
      from,
      to,
      edgeIds: [],
      nodeIds: [from],
      stepsList: [],
      distanceM: 0,
      stepsM: 0,
      idealDistanceM: idealUnrestricted.found ? idealUnrestricted.distance : 0,
      detours: [],
      checks: [],
      found: false,
      blockers,
    }
  }

  const stepsM = actual.stepsList.filter((s) => s.steps).reduce((sum, s) => sum + s.lengthM, 0)
  return {
    from,
    to,
    edgeIds: actual.stepsList.map((s) => s.edgeId),
    nodeIds: actual.nodeIds,
    stepsList: actual.stepsList,
    distanceM: actual.distance,
    stepsM,
    idealDistanceM: idealUnrestricted.found ? idealUnrestricted.distance : actual.distance,
    detours: buildDetours(graph, closures, conditions, physicalIdeal),
    checks: buildChecks(graph, closures, conditions, actual.stepsList),
    found: true,
    blockers: [],
  }
}

export function planRoute(req: PlanRequest): RouteResult {
  const { graph, closures, conditions, start, stops } = req
  const offset = req.indexOffset ?? 0
  const nameOf = nodeMap(graph)

  const legs: LegResult[] = []
  let cursor = start
  let totalDistanceM = 0
  let totalStepsM = 0
  let firstUnreachableStop: UnreachableStop | undefined

  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i]
    const leg = planLeg(graph, closures, conditions, cursor, stop)
    if (!leg.found) {
      // 失败段也放进来, 让 UI 能显示"卡在哪一段"
      legs.push(leg)
      const relaxations = buildRelaxations(graph, closures, conditions, cursor, stop)
      firstUnreachableStop = {
        nodeId: stop,
        name: nameOf.get(stop) ?? stop,
        index: i + offset,
        blockers: leg.blockers,
        relaxations,
      }
      break
    }
    legs.push(leg)
    totalDistanceM += leg.distanceM
    totalStepsM += leg.stepsM
    cursor = stop
  }

  return {
    legs,
    found: !firstUnreachableStop,
    firstUnreachableStop,
    totalDistanceM,
    totalStepsM,
  }
}

export function freezeLeg(leg: LegResult): LegResult {
  return { ...leg, frozen: true }
}

export function routeStepKey(edgeId: string, forward: boolean): string {
  return `${edgeId}|${forward ? 'f' : 'b'}`
}

function segmentKey(step: RouteStep): string {
  return routeStepKey(step.edgeId, step.forward)
}

function toSegment(step: RouteStep, nameOf: Map<string, string>): CompareSegment {
  return {
    edgeId: step.edgeId,
    street: step.street,
    fromName: nameOf.get(step.from) ?? step.from,
    toName: nameOf.get(step.to) ?? step.to,
    forward: step.forward,
    lengthM: step.lengthM,
  }
}

/** 按"实际边 + 实际通行方向"比较, 同名街巷拆段后不会串味. */
export function compareRoutes(
  graph: StreetGraph,
  a: LegResult[],
  b: LegResult[],
  foundA = true,
  foundB = true,
): CompareReport {
  const nameOf = nodeMap(graph)
  const stepsA = a.flatMap((l) => l.stepsList)
  const stepsB = b.flatMap((l) => l.stepsList)
  const mapA = new Map(stepsA.map((s) => [segmentKey(s), s]))
  const mapB = new Map(stepsB.map((s) => [segmentKey(s), s]))

  const common: CompareSegment[] = []
  const onlyA: CompareSegment[] = []
  const onlyB: CompareSegment[] = []

  for (const [key, step] of mapA) {
    const seg = toSegment(step, nameOf)
    const other = mapB.get(key)
    if (other) {
      common.push(seg)
      continue
    }
    const oppositeKey = `${step.edgeId}|${step.forward ? 'b' : 'f'}`
    const opposite = mapB.get(oppositeKey)
    if (opposite) {
      seg.opposite = true
      seg.directionNote = `A 走 ${seg.fromName}→${seg.toName}, B 反向走`
    }
    onlyA.push(seg)
  }

  for (const [key, step] of mapB) {
    if (mapA.has(key)) continue
    const seg = toSegment(step, nameOf)
    const oppositeKey = `${step.edgeId}|${step.forward ? 'b' : 'f'}`
    if (mapA.has(oppositeKey)) {
      seg.opposite = true
      seg.directionNote = `B 走 ${seg.fromName}→${seg.toName}, A 反向走`
    }
    onlyB.push(seg)
  }

  return {
    common,
    onlyA,
    onlyB,
    distanceA: a.reduce((sum, l) => sum + l.distanceM, 0),
    distanceB: b.reduce((sum, l) => sum + l.distanceM, 0),
    aFound: foundA,
    bFound: foundB,
  }
}

/** 供测试与 UI 使用: 某条边是否允许按给定方向通行 */
export function canTraverse(
  graph: StreetGraph,
  closures: ClosureDef[],
  conditions: Conditions,
  edgeId: string,
  direction: 'forward' | 'backward',
): boolean {
  const edge = findEdge(graph, edgeId)
  if (!edge) return false
  return allowed(graph, closures, conditions, {
    edgeId,
    from: direction === 'forward' ? edge.from : edge.to,
    to: direction === 'forward' ? edge.to : edge.from,
    forward: direction === 'forward',
  })
}

export interface TrialResult {
  found: boolean
  stepsList: RouteStep[]
  nodeIds: string[]
  distanceM: number
  stepsM: number
}

/** 试算: 只松开一项限制, 其余条件保持不变. 不做任何持久化. */
export function trialLeg(
  graph: StreetGraph,
  closures: ClosureDef[],
  conditions: Conditions,
  from: string,
  to: string,
  relaxId: string,
): TrialResult {
  const relaxed = conditionsWith(conditions, closures, relaxId)
  const result = shortestPath(graph, closures, relaxed, from, to)
  if (!result.found) {
    return { found: false, stepsList: [], nodeIds: [], distanceM: 0, stepsM: 0 }
  }
  return {
    found: true,
    stepsList: result.stepsList,
    nodeIds: result.nodeIds,
    distanceM: result.distance,
    stepsM: result.stepsList.filter((s) => s.steps).reduce((sum, s) => sum + s.lengthM, 0),
  }
}

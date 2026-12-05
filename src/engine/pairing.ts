import { hash32 } from './rng'
import { buildHistoryIndex, edgeKeyOf, pairKey } from './history'
import {
  type CandidatePlan,
  type ConflictFix,
  type ConflictItem,
  type PairFlag,
  type PlanMetrics,
  type RepeatDetail,
  type RolePair,
  type SolveInput,
  type SolveResult,
  type Student,
} from './types'

const TOP_K_DEFAULT = 6
/** 诊断时贪心撤项的最大步数 */
const MAX_DIAG_STEPS = 8

/** 评分过程中的轻量候选（位置已按规则选好） */
interface ScoredPlan {
  key: string
  pairs: RolePair[]
  observerId?: string
  metrics: PlanMetrics
}

interface FixedItem {
  kind: 'must' | 'lock'
  id: string
  a: string
  b: string
  lead?: string
  respond?: string
}

interface FixedEdge {
  key: string
  a: string
  b: string
  items: FixedItem[]
  /** 若锁定时连位置一起说定，则角色固定 */
  roleFixed?: RolePair
}

interface FixCandidate {
  key: string
  fix: ConflictFix
  apply: (input: SolveInput) => SolveInput
}

type HistoryIndex = ReturnType<typeof buildHistoryIndex>

/* ------------------------------------------------------------------ */
/* 对外入口                                                            */
/* ------------------------------------------------------------------ */

export function solvePlans(input: SolveInput): SolveResult {
  const studentMap = new Map(input.students.map((s) => [s.id, s]))
  const history = buildHistoryIndex(input.records)

  const participantSet = new Set(input.participantIds.filter((id) => studentMap.has(id)))
  const removedSet = new Set(input.removedIds.filter((id) => participantSet.has(id)))
  const pool = [...participantSet].filter((id) => !removedSet.has(id)).sort()

  const fixedItems: FixedItem[] = [
    ...input.mustPairs.map((m) => ({ kind: 'must' as const, id: m.id, a: m.a, b: m.b })),
    ...input.locks.map((l) => ({
      kind: 'lock' as const,
      id: l.id,
      a: l.a,
      b: l.b,
      lead: l.lead,
      respond: l.respond,
    })),
  ]

  const conflicts = detectStaticConflicts(input, fixedItems, participantSet, removedSet, studentMap)
  const structuralBlocker = conflicts.some(
    (c) => c.kind === 'missing-member' || c.kind === 'fixed-overlap',
  )

  if (structuralBlocker) {
    return { feasible: false, totalLegal: 0, plans: [], conflicts: dedupeConflicts(conflicts) }
  }

  if (pool.length < 2) {
    conflicts.push({
      kind: 'infeasible',
      title: `本轮可排人数只有 ${pool.length} 人`,
      detail: '至少需要 2 位同学才能配成一组；请勾选更多参与同学，或恢复被临时移出的人。',
      fixes: buildPoolFixes(input, removedSet, participantSet),
    })
    return { feasible: false, totalLegal: 0, plans: [], conflicts: dedupeConflicts(conflicts) }
  }

  const fixedEdges = buildFixedEdges(fixedItems)

  // 防御：固定边端点必须都在当前名单内
  if (!fixedEdges.every((e) => pool.includes(e.a) && pool.includes(e.b))) {
    return { feasible: false, totalLegal: 0, plans: [], conflicts: dedupeConflicts(conflicts) }
  }

  // 固定边（必同组/锁定）若直接落在某个错开组里，则无合法方案
  if (fixedEdges.some((e) => sepBlocks(input.sepGroups, e.a, e.b))) {
    return { feasible: false, totalLegal: 0, plans: [], conflicts: dedupeConflicts(conflicts) }
  }

  const search = runSearch(input, pool, fixedEdges, history, input.students, Number.POSITIVE_INFINITY)

  if (search.raw.length === 0) {
    const diagnosis = diagnoseInfeasibility(input)
    return {
      feasible: false,
      totalLegal: 0,
      plans: [],
      conflicts: dedupeConflicts([...conflicts, ...diagnosis]),
    }
  }

  const ranked = sortPlans(search.raw)
  const topK = Math.max(1, Math.min(input.topK ?? TOP_K_DEFAULT, ranked.length, 20))
  const edgeInfo = new Map<string, { locked: boolean; must: boolean; roleFixed: boolean }>()
  for (const e of fixedEdges) {
    edgeInfo.set(e.key, {
      locked: e.items.some((i) => i.kind === 'lock'),
      must: e.items.some((i) => i.kind === 'must'),
      roleFixed: Boolean(e.roleFixed),
    })
  }

  const plans: CandidatePlan[] = ranked.slice(0, topK).map((p) => toCandidatePlan(p, history, edgeInfo))

  return {
    feasible: true,
    totalLegal: search.total,
    plans,
    conflicts: dedupeConflicts(conflicts),
  }
}

/** 快速判断某组输入是否存在至少一种合法排法（冲突诊断用，找到第一个就停） */
export function hasAnySolution(input: SolveInput): boolean {
  const studentMap = new Map(input.students.map((s) => [s.id, s]))
  const participantSet = new Set(input.participantIds.filter((id) => studentMap.has(id)))
  const removedSet = new Set(input.removedIds.filter((id) => participantSet.has(id)))
  const pool = [...participantSet].filter((id) => !removedSet.has(id)).sort()
  if (pool.length < 2) return false

  const fixedItems: FixedItem[] = [
    ...input.mustPairs.map((m) => ({ kind: 'must' as const, id: m.id, a: m.a, b: m.b })),
    ...input.locks.map((l) => ({
      kind: 'lock' as const,
      id: l.id,
      a: l.a,
      b: l.b,
      lead: l.lead,
      respond: l.respond,
    })),
  ]
  const conflicts = detectStaticConflicts(input, fixedItems, participantSet, removedSet, studentMap)
  if (conflicts.some((c) => c.kind === 'missing-member' || c.kind === 'fixed-overlap')) return false

  const fixedEdges = buildFixedEdges(fixedItems)
  if (!fixedEdges.every((e) => pool.includes(e.a) && pool.includes(e.b))) return false
  if (fixedEdges.some((e) => sepBlocks(input.sepGroups, e.a, e.b))) return false

  const history = buildHistoryIndex(input.records)
  return runSearch(input, pool, fixedEdges, history, input.students, 1).raw.length > 0
}

/* ------------------------------------------------------------------ */
/* 静态冲突检测（给出具体要撤掉哪一项）                                 */
/* ------------------------------------------------------------------ */

function detectStaticConflicts(
  input: SolveInput,
  fixedItems: FixedItem[],
  participantSet: Set<string>,
  removedSet: Set<string>,
  studentMap: Map<string, Student>,
): ConflictItem[] {
  const out: ConflictItem[] = []
  const name = (id: string) => studentMap.get(id)?.name ?? id
  const itemLabel = (it: FixedItem) =>
    `${name(it.a)} × ${name(it.b)}（${it.kind === 'lock' ? '已锁定的一对' : '要求今天同组'}）`

  // 1) 约定里的人被移出 / 取消勾选
  for (const it of fixedItems) {
    for (const member of [it.a, it.b]) {
      if (removedSet.has(member)) {
        out.push({
          kind: 'missing-member',
          title: `约定的 ${itemLabel(it)} 里，${name(member)} 已被临时移出`,
          detail: `这对约定要求两人今天同组，但 ${name(member)} 不在本轮可排名单中，锁定的一对无法在缺人时保留。`,
          fixes: [
            { action: 'restore-removed', targetId: member, label: `恢复「${name(member)}」回到本轮` },
            it.kind === 'lock'
              ? { action: 'unlock', targetId: it.id, label: `解除锁定「${name(it.a)}×${name(it.b)}」` }
              : { action: 'remove-must', targetId: it.id, label: `撤掉必同组约定「${name(it.a)}×${name(it.b)}」` },
          ],
        })
      } else if (!participantSet.has(member)) {
        out.push({
          kind: 'missing-member',
          title: `约定的 ${itemLabel(it)} 里，${name(member)} 没有勾选参与`,
          detail: '必同组/锁定的两位同学都需要在本次参与名单里。',
          fixes: [
            { action: 'include-student', targetId: member, label: `把「${name(member)}」勾回参与名单` },
            it.kind === 'lock'
              ? { action: 'unlock', targetId: it.id, label: `解除锁定「${name(it.a)}×${name(it.b)}」` }
              : { action: 'remove-must', targetId: it.id, label: `撤掉必同组约定「${name(it.a)}×${name(it.b)}」` },
          ],
        })
      }
    }
  }

  // 2) 两条固定边共用同一个人（一人不能占两组）
  const studentToItems = new Map<string, FixedItem[]>()
  for (const it of fixedItems) {
    for (const m of [it.a, it.b]) {
      const list = studentToItems.get(m) ?? []
      if (!list.some((x) => x.kind === it.kind && x.id === it.id)) list.push(it)
      studentToItems.set(m, list)
    }
  }
  for (const [sid, items] of studentToItems) {
    const distinct = new Map<string, FixedItem>()
    for (const it of items) distinct.set(`${it.kind}:${it.id}`, it)
    if (distinct.size >= 2) {
      const arr = [...distinct.values()]
      out.push({
        kind: 'fixed-overlap',
        title: `「${name(sid)}」同时被两条约定占用`,
        detail: `${arr.map(itemLabel).join('；')}。每位同学一轮只能在一个组里，请保留其中一条约定。`,
        fixes: arr.map((it) =>
          it.kind === 'lock'
            ? { action: 'unlock' as const, targetId: it.id, label: `解除锁定「${name(it.a)}×${name(it.b)}」` }
            : { action: 'remove-must' as const, targetId: it.id, label: `撤掉必同组「${name(it.a)}×${name(it.b)}」` },
        ),
      })
    }
  }

  // 3) 固定对 与 错开组 直接矛盾
  for (const it of fixedItems) {
    for (const g of input.sepGroups) {
      if (g.memberIds.includes(it.a) && g.memberIds.includes(it.b)) {
        const groupNames = g.memberIds.map((id) => name(id)).join('、')
        out.push({
          kind: 'must-sep',
          title: `「${name(it.a)}×${name(it.b)}」既要同组又要错开`,
          detail: `这条${it.kind === 'lock' ? '锁定' : '必同组'}约定要求两人在一起，但错开组「${groupNames}」要求组内任意两人都不同组，两项约定不能同时满足。`,
          fixes: [
            it.kind === 'lock'
              ? { action: 'unlock', targetId: it.id, label: `解除「${name(it.a)}×${name(it.b)}」的锁定` }
              : { action: 'remove-must', targetId: it.id, label: `撤掉「${name(it.a)}×${name(it.b)}」必同组` },
            { action: 'remove-sep', targetId: g.id, label: `删除错开组「${groupNames}」` },
          ],
        })
      }
    }
  }

  return out
}

function buildPoolFixes(
  input: SolveInput,
  removedSet: Set<string>,
  participantSet: Set<string>,
): ConflictFix[] {
  const fixes: ConflictFix[] = []
  for (const id of input.removedIds) {
    if (removedSet.has(id)) fixes.push({ action: 'restore-removed', targetId: id, label: `恢复被移出的同学` })
  }
  for (const s of input.students) {
    if (!participantSet.has(s.id)) {
      fixes.push({ action: 'include-student', targetId: s.id, label: `勾选「${s.name}」参与` })
    }
  }
  return fixes.slice(0, 6)
}

/** 枚举无解时，逐项试探撤掉哪条约定能恢复可行；必要时贪心给出一串撤项 */
function diagnoseInfeasibility(input: SolveInput): ConflictItem[] {
  const candidates = buildFixCandidates(input)
  if (candidates.length === 0) return []

  for (const cand of candidates) {
    if (hasAnySolution(cand.apply(input))) {
      return [
        {
          kind: 'infeasible',
          title: '现有约定组合下找不到合法排法',
          detail: '错开组与配对人数互相牵制。撤掉下面这一项后即可排出合法方案：',
          fixes: [cand.fix],
        },
      ]
    }
  }

  const droppedKeys = new Set<string>()
  const chosen: ConflictFix[] = []
  let working = input
  for (let step = 0; step < MAX_DIAG_STEPS; step += 1) {
    if (hasAnySolution(working)) break
    const cands = buildFixCandidates(working).filter((c) => !droppedKeys.has(c.key))
    if (cands.length === 0) break
    let chosenCand: FixCandidate | undefined
    for (const cand of cands) {
      if (hasAnySolution(cand.apply(working))) {
        chosenCand = cand
        break
      }
    }
    if (!chosenCand) chosenCand = cands[0]
    droppedKeys.add(chosenCand.key)
    chosen.push(chosenCand.fix)
    working = chosenCand.apply(working)
  }

  if (chosen.length === 0) return []
  return [
    {
      kind: 'infeasible',
      title: '现有约定组合下找不到合法排法，需要撤掉多项',
      detail: '下面按建议顺序撤掉约定（每撤一项都可以重新排一次）：',
      fixes: chosen,
    },
  ]
}

function buildFixCandidates(input: SolveInput): FixCandidate[] {
  const list: FixCandidate[] = []
  for (const m of input.mustPairs) {
    list.push({
      key: `must:${m.id}`,
      fix: { action: 'remove-must', targetId: m.id, label: '撤掉一条必同组约定' },
      apply: (cur) => ({ ...cur, mustPairs: cur.mustPairs.filter((x) => x.id !== m.id) }),
    })
  }
  for (const g of input.sepGroups) {
    list.push({
      key: `sep:${g.id}`,
      fix: { action: 'remove-sep', targetId: g.id, label: '删除一个错开组' },
      apply: (cur) => ({ ...cur, sepGroups: cur.sepGroups.filter((x) => x.id !== g.id) }),
    })
  }
  for (const l of input.locks) {
    list.push({
      key: `lock:${l.id}`,
      fix: { action: 'unlock', targetId: l.id, label: '解除一对锁定' },
      apply: (cur) => ({ ...cur, locks: cur.locks.filter((x) => x.id !== l.id) }),
    })
  }
  for (const id of input.removedIds) {
    list.push({
      key: `restore:${id}`,
      fix: { action: 'restore-removed', targetId: id, label: '恢复一位被移出的同学' },
      apply: (cur) => ({ ...cur, removedIds: cur.removedIds.filter((x) => x !== id) }),
    })
  }
  for (const s of input.students) {
    if (!input.participantIds.includes(s.id)) {
      list.push({
        key: `include:${s.id}`,
        fix: { action: 'include-student', targetId: s.id, label: `勾选同学「${s.name}」` },
        apply: (cur) =>
          cur.participantIds.includes(s.id)
            ? cur
            : { ...cur, participantIds: [...cur.participantIds, s.id] },
      })
    }
  }
  return list
}

function dedupeConflicts(items: ConflictItem[]): ConflictItem[] {
  const seen = new Set<string>()
  const out: ConflictItem[] = []
  for (const c of items) {
    const k = `${c.kind}|${c.title}|${c.fixes.map((f) => `${f.action}:${f.targetId}`).join(',')}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push(c)
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 枚举与评分                                                          */
/* ------------------------------------------------------------------ */

function buildFixedEdges(items: FixedItem[]): FixedEdge[] {
  const map = new Map<string, FixedEdge>()
  for (const it of items) {
    const key = pairKey(it.a, it.b)
    let edge = map.get(key)
    if (!edge) {
      const [lo, hi] = [it.a, it.b].sort()
      edge = { key, a: lo, b: hi, items: [] }
      map.set(key, edge)
    }
    edge.items.push(it)
    if (it.kind === 'lock' && it.lead && it.respond) {
      if ((it.lead === it.a && it.respond === it.b) || (it.lead === it.b && it.respond === it.a)) {
        edge.roleFixed = { lead: it.lead, respond: it.respond }
      }
    }
  }
  return [...map.values()]
}

function sepBlocks(sepGroups: SolveInput['sepGroups'], x: string, y: string): boolean {
  return sepGroups.some((g) => g.memberIds.includes(x) && g.memberIds.includes(y))
}

/**
 * 枚举全部合法的「配对组合 + 旁听人选」，每个组合为每对选好最优位置后评分。
 * cap 仅用于冲突诊断时找到第一个可行解即停；正式求解传 Infinity。
 */
function runSearch(
  input: SolveInput,
  pool: string[],
  fixedEdges: FixedEdge[],
  history: HistoryIndex,
  students: Student[],
  cap: number,
): { raw: ScoredPlan[]; total: number } {
  const studentMap = new Map(students.map((s) => [s.id, s]))
  const preserveEdges = new Map<string, RolePair>()
  for (const p of input.preserve?.pairs ?? []) preserveEdges.set(edgeKeyOf(p), p)

  const fixedEndpoints = new Set<string>()
  for (const e of fixedEdges) {
    fixedEndpoints.add(e.a)
    fixedEndpoints.add(e.b)
  }
  const free = pool.filter((id) => !fixedEndpoints.has(id)).sort()

  const raw: ScoredPlan[] = []
  let total = 0
  let stop = false

  const buildLeaf = (freeMatches: [string, string][], observer?: string): ScoredPlan => {
    const unoriented: { x: string; y: string; fixed?: FixedEdge }[] = [
      ...fixedEdges.map((e) => ({ x: e.a, y: e.b, fixed: e })),
      ...freeMatches.map(([x, y]) => ({ x, y })),
    ]

    const pairs: RolePair[] = []
    let positionGain = 0
    let levelLeadBonus = 0
    let repeatCount = 0
    let preservedCount = 0

    for (const up of unoriented) {
      const pair = up.fixed?.roleFixed
        ? { ...up.fixed.roleFixed }
        : chooseOrientation(up.x, up.y, input.seed, history, studentMap)
      pairs.push(pair)

      if (history.edgeMap.has(edgeKeyOf(pair))) repeatCount += 1
      positionGain += novelGain(pair.lead, 'lead', history) + novelGain(pair.respond, 'respond', history)
      levelLeadBonus += studentMap.get(pair.lead)?.level ?? 0
      if (preserveEdges.has(edgeKeyOf(pair))) preservedCount += 1
    }

    const observerCover = observer
      ? (history.roleCount.get(observer)?.lead ? 1 : 0) +
        (history.roleCount.get(observer)?.respond ? 1 : 0)
      : 0

    const orientedSorted = [...pairs].sort((p1, p2) => edgeKeyOf(p1).localeCompare(edgeKeyOf(p2)))
    const canonical =
      `obs=${observer ?? 'none'};` + orientedSorted.map((p) => `${p.lead}>${p.respond}`).join(',')
    const tieHash = hash32(`${input.seed}::${canonical}`)

    const metrics: PlanMetrics = {
      pairCount: pairs.length,
      repeatCount,
      positionGain,
      levelLeadBonus,
      observerCover,
      preservedCount,
      tieHash,
    }
    return { key: `${hash32(canonical).toString(36)}:${tieHash.toString(36)}`, pairs, observerId: observer, metrics }
  }

  const emit = (freeMatches: [string, string][], observer?: string) => {
    total += 1
    if (raw.length >= cap) {
      stop = true
      return
    }
    raw.push(buildLeaf(freeMatches, observer))
  }

  const enumerateMatchings = (ids: string[], acc: [string, string][], observer?: string) => {
    if (stop) return
    if (ids.length === 0) {
      emit(acc, observer)
      return
    }
    const x = ids[0]
    for (let k = 1; k < ids.length; k += 1) {
      if (stop) return
      const y = ids[k]
      if (sepBlocks(input.sepGroups, x, y)) continue
      const rest = ids.slice(1, k).concat(ids.slice(k + 1))
      enumerateMatchings(rest, [...acc, [x, y]], observer)
    }
  }

  if (free.length % 2 === 1) {
    for (let oi = 0; oi < free.length && !stop; oi += 1) {
      const observer = free[oi]
      const rest = free.filter((_, i) => i !== oi)
      enumerateMatchings(rest, [], observer)
    }
  } else {
    enumerateMatchings(free, [])
  }

  return { raw, total }
}

function novelGain(studentId: string, role: 'lead' | 'respond', history: HistoryIndex): number {
  const counts = history.roleCount.get(studentId)
  return !counts || counts[role] === 0 ? 1 : 0
}

/** 为一对固定的两人选择位置：先最大化新位置机会，再让更熟练者起读，最后用抽签号稳定兜底 */
function chooseOrientation(
  x: string,
  y: string,
  seed: number,
  history: HistoryIndex,
  studentMap: Map<string, Student>,
): RolePair {
  const gain = (id: string, role: 'lead' | 'respond') => novelGain(id, role, history)
  const o1Gain = gain(x, 'lead') + gain(y, 'respond')
  const o2Gain = gain(y, 'lead') + gain(x, 'respond')
  if (o1Gain !== o2Gain) {
    return o1Gain > o2Gain ? { lead: x, respond: y } : { lead: y, respond: x }
  }
  const lx = studentMap.get(x)?.level ?? 0
  const ly = studentMap.get(y)?.level ?? 0
  if (lx !== ly) {
    return lx > ly ? { lead: x, respond: y } : { lead: y, respond: x }
  }
  // 完全同分：用抽签号+对键做稳定二选一，换号可能改变取向，同号可复现
  const flip = hash32(`${seed}::orient::${pairKey(x, y)}`) % 2 === 1
  return flip ? { lead: y, respond: x } : { lead: x, respond: y }
}

function sortPlans(plans: ScoredPlan[]): ScoredPlan[] {
  return [...plans].sort((a, b) => {
    const m = a.metrics
    const n = b.metrics
    if (m.preservedCount !== n.preservedCount) return n.preservedCount - m.preservedCount
    if (m.repeatCount !== n.repeatCount) return m.repeatCount - n.repeatCount
    if (m.positionGain !== n.positionGain) return n.positionGain - m.positionGain
    if (m.levelLeadBonus !== n.levelLeadBonus) return n.levelLeadBonus - m.levelLeadBonus
    if (m.observerCover !== n.observerCover) return n.observerCover - m.observerCover
    if (m.tieHash !== n.tieHash) return m.tieHash - n.tieHash
    return a.key.localeCompare(b.key)
  })
}

function toCandidatePlan(
  p: ScoredPlan,
  history: HistoryIndex,
  edgeInfo: Map<string, { locked: boolean; must: boolean; roleFixed: boolean }>,
): CandidatePlan {
  const repeatDetails: RepeatDetail[] = p.pairs.flatMap((pair) => {
    const key = edgeKeyOf(pair)
    const occ = history.edgeMap.get(key)
    if (!occ) return []
    const [a, b] = key.split('|')
    return [{ key, a, b, occurrences: occ }]
  })

  const roleGains = p.pairs.flatMap((pair) => {
    const gains: { studentId: string; role: 'lead' | 'respond' }[] = []
    if (novelGain(pair.lead, 'lead', history)) gains.push({ studentId: pair.lead, role: 'lead' })
    if (novelGain(pair.respond, 'respond', history)) gains.push({ studentId: pair.respond, role: 'respond' })
    return gains
  })

  const pairFlags: PairFlag[] = p.pairs.map((pair) => {
    const key = edgeKeyOf(pair)
    const info = edgeInfo.get(key)
    return {
      key,
      lead: pair.lead,
      respond: pair.respond,
      locked: info?.locked ?? false,
      must: info?.must ?? false,
      preserved: false,
      roleFixed: info?.roleFixed ?? false,
    }
  })

  return {
    key: p.key,
    pairs: p.pairs,
    observerId: p.observerId,
    metrics: p.metrics,
    repeatDetails,
    roleGains,
    pairFlags,
  }
}

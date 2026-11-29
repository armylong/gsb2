/**
 * 拆装规则引擎 —— 纯函数，不依赖 Vue，方便单测。
 *
 * 约定：
 * - 柜子状态是 Record<partId, PartState> 的不可变快照，每次执行动作返回新快照
 * - 条件组（conditionGroups）：组与组之间是 AND（必须先拆的条件），
 *   组内是 OR（可以二选一/多选一的条件）
 */
import type {
  ActionKind,
  CabinetDef,
  Condition,
  ConditionResult,
  Draft,
  Evaluation,
  HistoryEntry,
  PartDef,
  PartState,
  QueueStep,
  Route,
  RouteResult,
  SimStepResult,
  SimulationResult,
} from './types'

let uidCounter = 0
export function nextUid(): string {
  uidCounter += 1
  return `u${Date.now().toString(36)}_${uidCounter}`
}

export function initialStates(cabinet: CabinetDef): Record<string, PartState> {
  const s: Record<string, PartState> = {}
  for (const p of cabinet.parts) s[p.id] = 'installed'
  return s
}

export function getPart(cabinet: CabinetDef, partId: string): PartDef {
  const p = cabinet.parts.find((x) => x.id === partId)
  if (!p) throw new Error(`未知部件: ${partId}`)
  return p
}

export const STATE_LABEL: Record<PartState, string> = {
  installed: '已装回',
  open: '已打开',
  removed: '已取出',
}

export const ACTION_LABEL: Record<ActionKind, string> = {
  remove: '取出',
  open: '打开',
  close: '合上',
  install: '装回',
}

function evalCondition(
  cabinet: CabinetDef,
  cond: Condition,
  states: Record<string, PartState>,
): ConditionResult {
  const current = states[cond.partId] ?? 'installed'
  return {
    partId: cond.partId,
    partName: getPart(cabinet, cond.partId).name,
    anyOf: cond.anyOf,
    label: cond.label,
    satisfied: cond.anyOf.includes(current),
    currentState: current,
  }
}

function evalRoute(
  cabinet: CabinetDef,
  route: Route,
  states: Record<string, PartState>,
  selfId: string,
): RouteResult {
  const groups = route.conditionGroups.map((g) => g.map((c) => evalCondition(cabinet, c, states)))
  const unsatisfiedGroups = groups.filter((g) => !g.some((c) => c.satisfied))
  const blockerIds = [
    ...new Set(
      route.conditionGroups
        .flat()
        .filter((c) => c.partId !== selfId)
        .map((c) => c.partId),
    ),
  ]
  return {
    routeId: route.id,
    label: route.label,
    view: route.view,
    groups,
    feasible: unsatisfiedGroups.length === 0,
    unsatisfiedGroups,
    blockerIds,
  }
}

function describeUnsatisfied(rr: RouteResult): string[] {
  return rr.unsatisfiedGroups.map((g) => {
    const options = g.map((c) => c.label).join(' 或 ')
    const current = g[0]
    return `需要「${options}」，当前${current.partName}为${STATE_LABEL[current.currentState]}`
  })
}

/** 评估单个动作（不修改状态）。条件没满足时柜子保持原样，只给出差什么。 */
export function evaluate(
  cabinet: CabinetDef,
  kind: ActionKind,
  partId: string,
  states: Record<string, PartState>,
  routeId?: string,
): Evaluation {
  const part = getPart(cabinet, partId)
  const current = states[partId] ?? 'installed'

  if (kind === 'open') {
    if (!part.openable) {
      return { kind, partId, feasible: false, reason: `${part.name}不是活动盖，不能打开`, warnings: [] }
    }
    if (current === 'removed') {
      return { kind, partId, feasible: false, reason: `${part.name}已经取出，不在柜上`, warnings: [] }
    }
    if (current === 'open') {
      return { kind, partId, feasible: false, reason: `${part.name}已经是打开状态`, warnings: [] }
    }
    return { kind, partId, feasible: true, reason: '', warnings: [] }
  }

  if (kind === 'close') {
    if (!part.openable) {
      return { kind, partId, feasible: false, reason: `${part.name}不是活动盖`, warnings: [] }
    }
    if (current !== 'open') {
      return { kind, partId, feasible: false, reason: `只有打开状态才能合上，当前为${STATE_LABEL[current]}`, warnings: [] }
    }
    return { kind, partId, feasible: true, reason: '', warnings: [] }
  }

  if (kind === 'remove') {
    if (current === 'removed') {
      return { kind, partId, feasible: false, reason: `${part.name}已经取出`, warnings: [] }
    }
    const routes = part.removalRoutes.map((r) => evalRoute(cabinet, r, states, partId))
    const chosen = routeId ? routes.find((r) => r.routeId === routeId) : undefined
    const target = chosen ?? routes.find((r) => r.feasible)
    if (target && target.feasible) {
      return { kind, partId, feasible: true, reason: '', routes, warnings: [] }
    }
    const focus = chosen ?? routes[0]
    const missing = focus ? describeUnsatisfied(focus) : ['没有可用的取出路线']
    return {
      kind,
      partId,
      feasible: false,
      reason: missing.join('；'),
      routes,
      warnings: [],
    }
  }

  // install
  if (current !== 'removed') {
    return {
      kind,
      partId,
      feasible: false,
      reason: `${part.name}当前为${STATE_LABEL[current]}，无需装回`,
      warnings: [],
    }
  }
  const routes = part.installRoutes.map((r) => evalRoute(cabinet, r, states, partId))
  const chosen = routeId ? routes.find((r) => r.routeId === routeId) : undefined
  const target = chosen ?? routes.find((r) => r.feasible)

  // 提前预警：装回后会挡住的、且仍处于 removed 的部件
  const warnings: string[] = []
  const blockedParts = part.installBlocks ?? []
  for (const blockedId of blockedParts) {
    if (states[blockedId] === 'removed') {
      warnings.push(`装回${part.name}后会挡住${getPart(cabinet, blockedId).name}，建议先装它`)
    }
  }
  // 队列上下文里的连带遮挡由 simulate 补充（那里知道后续步骤）

  if (target && target.feasible) {
    return { kind, partId, feasible: true, reason: '', routes, warnings }
  }
  const focus = chosen ?? routes[0]
  const missing = focus ? describeUnsatisfied(focus) : ['没有可用的装回路线']
  return {
    kind,
    partId,
    feasible: false,
    reason: missing.join('；'),
    routes,
    warnings,
  }
}

/** 真正执行一个可行动作，返回新状态（不可变更新）。 */
export function applyAction(
  states: Record<string, PartState>,
  kind: ActionKind,
  partId: string,
): Record<string, PartState> {
  const next = { ...states }
  if (kind === 'remove') next[partId] = 'removed'
  else if (kind === 'open') next[partId] = 'open'
  else if (kind === 'close') next[partId] = 'installed'
  else if (kind === 'install') next[partId] = 'installed'
  return next
}

/**
 * 模拟整条动作队列，不改真实状态。
 *
 * - 前面的步成功后，假设性更新模拟状态；某一步卡住时，模拟状态停在那里
 * - 卡住之后：依赖该步假设效果的后续步标 implicated（写明被第几步牵连），
 *   与这处无关的步骤仍然独立评估，单独可查是否可做
 * - 状态本身不对的步（如取出已取出的部件）标 skipped-state
 */
export function simulate(
  cabinet: CabinetDef,
  queue: QueueStep[],
  baseStates: Record<string, PartState>,
): SimulationResult {
  let simStates = { ...baseStates }
  let firstBlocked = -1
  const results: SimStepResult[] = []
  // 每个失败步：index -> 它假设会改变的部件，供后续牵连判定
  const blockedEffects = new Map<number, { partId: string; kind: ActionKind }>()

  queue.forEach((step, index) => {
    const part = getPart(cabinet, step.partId)
    const base: SimStepResult = {
      ...step,
      index,
      status: 'ok',
      missing: [],
      blockerIds: [],
      warnings: [],
      detail: '',
    }

    // 牵连判定：本步的部件是否被前面某个失败步「假设会改动」
    const causing = [...blockedEffects.entries()].find(([, eff]) => {
      if (eff.partId === step.partId) return true
      // 失败步的部件还挡着本部件的路线条件
      const def = getPart(cabinet, step.partId)
      const routes =
        step.kind === 'install' ? def.installRoutes : step.kind === 'remove' ? def.removalRoutes : []
      return routes.some((r) =>
        r.conditionGroups.some((g) => g.some((c) => c.partId === eff.partId)),
      )
    })

    if (causing) {
      const [causedByStep, eff] = causing
      const effPart = getPart(cabinet, eff.partId).name
      results.push({
        ...base,
        status: 'implicated',
        causedByStep,
        detail: `受第 ${causedByStep + 1} 步牵连：${effPart}的${ACTION_LABEL[eff.kind]}没有完成，本步结果暂不可信`,
      })
      return
    }

    // 状态前提检查
    const cur = simStates[step.partId] ?? 'installed'
    if (step.kind === 'remove' && cur === 'removed') {
      results.push({ ...base, status: 'skipped-state', detail: `${part.name}已经取出，此步多余` })
      return
    }
    if (step.kind === 'install' && cur !== 'removed') {
      results.push({
        ...base,
        status: 'skipped-state',
        detail: `${part.name}还在柜上（${STATE_LABEL[cur]}），无需装回`,
      })
      return
    }
    if (step.kind === 'open' && cur !== 'installed') {
      results.push({ ...base, status: 'skipped-state', detail: `${part.name}当前为${STATE_LABEL[cur]}` })
      return
    }
    if (step.kind === 'close' && cur !== 'open') {
      results.push({ ...base, status: 'skipped-state', detail: `${part.name}当前为${STATE_LABEL[cur]}` })
      return
    }

    const ev = evaluate(cabinet, step.kind, step.partId, simStates, step.routeId)

    // 装回连带预警：本步装回后，队列后面还有谁在等着装这个被挡部件
    const extraWarnings = [...ev.warnings]
    if (step.kind === 'install' && ev.feasible) {
      for (const blockedId of part.installBlocks ?? []) {
        const later = queue
          .slice(index + 1)
          .find((s) => s.partId === blockedId && s.kind === 'install')
        if (later && simStates[blockedId] === 'removed') {
          extraWarnings.push(
            `注意：第 ${queue.indexOf(later) + 1} 步才装${getPart(cabinet, blockedId).name}，届时会被本步挡住`,
          )
        }
      }
    }

    if (!ev.feasible) {
      if (firstBlocked === -1) firstBlocked = index
      blockedEffects.set(index, { partId: step.partId, kind: step.kind })
      const chosenRoute = ev.routes?.find((r) => r.routeId === step.routeId) ?? ev.routes?.[0]
      const missing = chosenRoute ? describeUnsatisfied(chosenRoute) : [ev.reason]
      results.push({
        ...base,
        status: 'blocked',
        missing,
        blockerIds: chosenRoute?.blockerIds ?? [],
        warnings: extraWarnings,
        detail: missing.join('；'),
      })
      return
    }

    // 成功：假设性推进模拟状态
    simStates = applyAction(simStates, step.kind, step.partId)
    results.push({
      ...base,
      status: 'ok',
      warnings: extraWarnings,
      blockerIds: ev.routes?.find((r) => r.routeId === step.routeId)?.blockerIds ?? [],
      detail:
        step.kind === 'install' && extraWarnings.length
          ? `可以装回，但有预警：${extraWarnings.join('；')}`
          : '本步可做',
    })
  })

  const feasiblePrefix = firstBlocked === -1 ? results.filter((r) => r.status === 'ok').length : firstBlocked
  return { steps: results, firstBlocked, feasiblePrefix }
}

/** 组装导出的步骤单文本（区分打开/取出/装回，标明路线选择） */
export function exportStepSheet(
  cabinet: CabinetDef,
  history: HistoryEntry[],
  queue: QueueStep[],
): string {
  const lines: string[] = []
  lines.push(`# ${cabinet.name} · 拆装步骤单`)
  lines.push(`导出时间：${new Date().toLocaleString('zh-CN')}`)
  lines.push('')
  lines.push('## 实际执行记录')
  if (history.length === 0) {
    lines.push('（暂无）')
  } else {
    for (const h of history) {
      const route = h.routeLabel ? `｜路线：${h.routeLabel}` : ''
      const note = h.note ? `｜备注：${h.note}` : ''
      lines.push(`${h.seq}. 【${ACTION_LABEL[h.kind]}】${h.partName}${route}${note}`)
    }
  }
  lines.push('')
  lines.push('## 试走队列（含路线选择）')
  if (queue.length === 0) {
    lines.push('（暂无）')
  } else {
    queue.forEach((s, i) => {
      const part = getPart(cabinet, s.partId)
      let routeLabel = ''
      if (s.routeId) {
        const r =
          (s.kind === 'install' ? part.installRoutes : part.removalRoutes).find(
            (x) => x.id === s.routeId,
          )
        routeLabel = r ? `｜路线：${r.label}` : ''
      }
      const note = s.note ? `｜备注：${s.note}` : ''
      lines.push(`${i + 1}. 【${ACTION_LABEL[s.kind]}】${part.name}${routeLabel}${note}`)
    })
  }
  return lines.join('\n')
}

/** 草案存取（localStorage） */
const DRAFT_KEY = 'cabinet-workshop-drafts-v1'

export function loadDrafts(): Draft[] {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    return raw ? (JSON.parse(raw) as Draft[]) : []
  } catch {
    return []
  }
}

export function saveDrafts(drafts: Draft[]): void {
  localStorage.setItem(DRAFT_KEY, JSON.stringify(drafts))
}

import type { ClosureDef, Conditions, RouteStep, StreetGraph } from './types'

export function nameMap(graph: StreetGraph): Map<string, string> {
  return new Map(graph.nodes.map((n) => [n.id, n.name]))
}

export interface StreetGroup {
  street: string
  steps: RouteStep[]
  totalM: number
  segmentCount: number
}

/** 相邻同名路段合并成一组, 但组内仍逐段列出真实端点. */
export function groupSteps(steps: RouteStep[]): StreetGroup[] {
  const groups: StreetGroup[] = []
  for (const step of steps) {
    const last = groups[groups.length - 1]
    if (last && last.street === step.street) {
      last.steps.push(step)
      last.totalM += step.lengthM
      last.segmentCount += 1
    } else {
      groups.push({ street: step.street, steps: [step], totalM: step.lengthM, segmentCount: 1 })
    }
  }
  return groups
}

export function closureTags(
  step: RouteStep,
  closures: ClosureDef[],
  conditions: Conditions,
  graph: StreetGraph,
): string[] {
  const tags: string[] = []
  if (step.steps) tags.push('台阶')
  const edge = graph.edges.find((e) => e.id === step.edgeId)
  if (edge?.oneway) tags.push('单行路段')
  for (const c of closures) {
    if (c.edgeId !== step.edgeId || !conditions.closures[c.id]) continue
    const blockedForward = c.side === 'both' || (c.side === 'forward' && step.forward) || (c.side === 'backward' && !step.forward)
    if (blockedForward) tags.push('封闭中')
    else tags.push('单侧封闭 · 本段仍可走')
  }
  return tags
}

export function metres(value: number): string {
  return `${Math.round(value)} m`
}

export function closureSideText(c: ClosureDef, graph: StreetGraph): string {
  const edge = graph.edges.find((e) => e.id === c.edgeId)
  if (!edge) return '未知路段'
  const names = nameMap(graph)
  const from = names.get(edge.from) ?? edge.from
  const to = names.get(edge.to) ?? edge.to
  if (c.side === 'both') return `${from} ↔ ${to} 双向封闭`
  if (c.side === 'forward') return `只封 ${from} → ${to}, 反向仍可走`
  return `只封 ${to} → ${from}, 反向仍可走`
}

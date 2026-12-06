import { NODES, OPENINGS, isExterior } from './data'
import type {
  AffectedNode,
  Comparison,
  Config,
  DirectChange,
  NodeId,
  RoomStatus,
  Solution,
} from './types'

function describeOpening(config: Config, id: string): string {
  const def = OPENINGS.find((o) => o.id === id)!
  const s = config.openings[id]
  if (!s.open) return '关闭'
  const parts: string[] = [`开度 ${s.size}%`]
  if (def.hasFan) {
    parts.push(s.fanOn ? (s.fanDir === 1 ? '风机向室内送' : '风机向室外排') : '风机停')
  }
  return parts.join(' · ')
}

export function diffConfigs(base: Config | null, now: Config): Comparison {
  const result: Comparison = {
    directEdgeIds: [],
    changedEdgeIds: [],
    propagatedEdgeIds: [],
    directChanges: [],
    affected: [],
    edgeChanges: [],
    hasBaseline: base !== null,
  }
  if (!base) return result

  const directChanges: DirectChange[] = []
  for (const id of ['OW', 'OE', 'OS'] as const) {
    if (base.outside[id] !== now.outside[id]) {
      directChanges.push({
        id,
        kind: 'outside',
        label: `${NODES[id].name}压力`,
        before: `${base.outside[id]} Pa`,
        after: `${now.outside[id]} Pa`,
      })
    }
  }
  for (const def of OPENINGS) {
    const a = base.openings[def.id]
    const b = now.openings[def.id]
    if (!a || !b) continue
    if (a.open !== b.open || a.size !== b.size || a.fanOn !== b.fanOn || a.fanDir !== b.fanDir) {
      const key = `${a.open}|${a.size}|${a.fanOn}|${a.fanDir}`
      const proposed = `${b.open}|${b.size}|${b.fanOn}|${b.fanDir}`
      if (key !== proposed) {
        directChanges.push({
          id: def.id,
          kind: 'opening',
          label: def.name,
          before: describeOpening(base, def.id),
          after: describeOpening(now, def.id),
        })
      }
    }
  }

  result.directChanges = directChanges
  result.directEdgeIds = directChanges
    .filter((c) => c.kind === 'opening')
    .map((c) => c.id)

  return result
}

export function annotatePropagation(
  comparison: Comparison,
  baseSolution: Solution | null,
  solution: Solution,
): Comparison {
  if (!comparison.hasBaseline || !baseSolution) return comparison
  const next: Comparison = {
    ...comparison,
    changedEdgeIds: [],
    propagatedEdgeIds: [],
    affected: [],
    edgeChanges: [],
  }

  for (const def of OPENINGS) {
    const a = baseSolution.edges[def.id]
    const b = solution.edges[def.id]
    if (!a || !b) continue
    const direct = comparison.directEdgeIds.includes(def.id)
    const changed =
      a.status !== b.status ||
      Math.abs(a.q - b.q) > 0.25 ||
      (a.direction !== b.direction && Math.abs(a.q - b.q) > 0.1) ||
      direct
    if (changed) {
      next.changedEdgeIds.push(def.id)
      next.edgeChanges.push({
        edgeId: def.id,
        name: def.name,
        baseQ: a.q,
        nowQ: b.q,
        baseStatus: a.status,
        nowStatus: b.status,
        direct,
      })
    }
  }

  const adjacency = new Map<string, Set<string>>()
  for (const id of [...Object.keys(NODES), ...Object.keys(comparison.directEdgeIds)]) adjacency.set(id, new Set())
  for (const def of OPENINGS) {
    adjacency.get(def.from)?.add(def.to)
    adjacency.get(def.to)?.add(def.from)
  }

  const visited = new Map<string, number>()
  const queue: Array<{ id: string; depth: number }> = []
  for (const change of comparison.directChanges) {
    if (change.kind === 'opening') {
      const def = OPENINGS.find((o) => o.id === change.id)!
      for (const side of [def.from, def.to]) {
        if (!visited.has(side)) {
          visited.set(side, 0)
          queue.push({ id: side, depth: 0 })
        }
      }
    } else {
      if (!visited.has(change.id)) {
        visited.set(change.id, 0)
        queue.push({ id: change.id, depth: 0 })
      }
    }
  }

  while (queue.length) {
    const cur = queue.shift()!
    for (const nb of adjacency.get(cur.id) ?? []) {
      if (!visited.has(nb)) {
        visited.set(nb, cur.depth + 1)
        queue.push({ id: nb, depth: cur.depth + 1 })
      }
    }
  }

  const affected: AffectedNode[] = []
  const directlyChangedExterior = new Set(
    comparison.directChanges.filter((c) => c.kind === 'outside').map((c) => c.id),
  )

  for (const [id, depth] of visited) {
    if (isExterior(id)) {
      if (!directlyChangedExterior.has(id)) continue
      affected.push({
        nodeId: id as NodeId,
        depth,
        reach: true,
        baseStatus: null,
        nowStatus: null,
        baseIn: null,
        nowIn: null,
      })
      continue
    }
    const baseRoom = baseSolution.rooms[id]
    const nowRoom = solution.rooms[id]
    const statusChanged = baseRoom?.status !== nowRoom?.status
    const flowChanged = Math.abs((baseRoom?.totalIn ?? 0) - (nowRoom?.totalIn ?? 0)) > 0.25
    if (depth > 0 && !statusChanged && !flowChanged) continue
    affected.push({
      nodeId: id as NodeId,
      depth,
      reach: statusChanged || flowChanged,
      baseStatus: baseRoom?.status ?? null,
      nowStatus: nowRoom?.status ?? null,
      baseIn: baseRoom?.totalIn ?? null,
      nowIn: nowRoom?.totalIn ?? null,
    })
  }

  next.propagatedEdgeIds = next.changedEdgeIds.filter(
    (id) => !comparison.directEdgeIds.includes(id),
  )

  next.affected = affected.sort((a, b) => a.depth - b.depth)
  return next
}

export const ROOM_STATUS_LABEL: Record<RoomStatus, string> = {
  flowing: '有明确流向',
  quiet: '安静 · 压力相当',
  cancelled: '进出抵消',
  isolated: '全出入口封闭',
  disconnected: '与外侧断开',
  noExterior: '无外侧开口',
}

export const ROOM_STATUS_SHORT: Record<RoomStatus, string> = {
  flowing: '流向',
  quiet: '安静',
  cancelled: '抵消',
  isolated: '封闭',
  disconnected: '断外',
  noExterior: '无外侧',
}

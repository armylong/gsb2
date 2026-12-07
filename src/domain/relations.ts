import type { Item, Relation, RelationCheck } from './types'

/**
 * 把"a 应先于 b"的关系当作有向边 a -> b:
 * - 有环即互相矛盾, BFS 找出最短的一圈并给出环上具体编号
 * - 无环时做拓扑排序, 同等可选节点按基准次序(现有可用排序)优先, 原排序不丢
 */
export function checkRelations(
  relations: Relation[],
  items: Item[],
  baseOrder: string[]
): RelationCheck {
  const idByCode = new Map(items.map((it) => [it.code, it.id]))
  const codeById = new Map(items.map((it) => [it.id, it.code]))

  interface Edge {
    from: string
    to: string
    relationId: string
  }
  const edges: Edge[] = []
  const resolved = new Map<string, { from: string; to: string }>()

  for (const rel of relations) {
    const from = idByCode.get(rel.beforeCode)
    const to = idByCode.get(rel.afterCode)
    // from === to 是自环, 保留为边, 交给环检测报矛盾
    if (!from || !to) {
      continue
    }
    edges.push({ from, to, relationId: rel.id })
    resolved.set(rel.id, { from, to })
  }

  const nodes = items.map((it) => it.id)
  const adj = new Map<string, string[]>(nodes.map((n) => [n, []]))
  for (const e of edges) adj.get(e.from)!.push(e.to)

  const cycleIds = findShortestCycle(nodes, adj)
  const hasCycle = cycleIds !== null

  const basePosition = new Map(baseOrder.map((id, i) => [id, i]))
  const constrainedOrder = hasCycle ? null : topoSort(nodes, adj, basePosition)

  const satisfied: Record<string, boolean> = {}
  for (const rel of relations) {
    const r = resolved.get(rel.id)
    if (!r || !constrainedOrder) {
      satisfied[rel.id] = false
      continue
    }
    satisfied[rel.id] = constrainedOrder.indexOf(r.from) < constrainedOrder.indexOf(r.to)
  }

  return {
    relations,
    hasCycle,
    shortestCycle: cycleIds ? cycleIds.map((id) => codeById.get(id) ?? id) : [],
    constrainedOrder,
    satisfied
  }
}

/** BFS 逐起点找回到起点的最短路, 即全局最短有向环 */
function findShortestCycle(nodes: string[], adj: Map<string, string[]>): string[] | null {
  let best: string[] | null = null
  for (const start of nodes) {
    // 自环: 长度 1
    if (adj.get(start)!.includes(start)) {
      const cycle = [start]
      if (!best || cycle.length < best.length) best = cycle
      continue
    }
    const parent = new Map<string, string>()
    const queue: string[] = [start]
    const seen = new Set<string>([start])
    let foundAt: string | null = null
    while (queue.length && foundAt === null) {
      const u = queue.shift() as string
      for (const v of adj.get(u)!) {
        if (v === start) {
          foundAt = u
          break
        }
        if (!seen.has(v)) {
          seen.add(v)
          parent.set(v, u)
          queue.push(v)
        }
      }
    }
    if (foundAt !== null) {
      const path: string[] = []
      let cur: string | undefined = foundAt
      while (cur !== undefined) {
        path.unshift(cur)
        cur = parent.get(cur)
      }
      if (!best || path.length < best.length) best = path
    }
  }
  return best
}

/** Kahn 拓扑排序; 入度为 0 的候选里始终取基准位次最靠前的, 无关节点保持原排序 */
function topoSort(
  nodes: string[],
  adj: Map<string, string[]>,
  basePosition: Map<string, number>
): string[] {
  const indegree = new Map<string, number>(nodes.map((n) => [n, 0]))
  for (const [u, vs] of adj) {
    for (const v of vs) {
      if (nodes.includes(u) && nodes.includes(v)) indegree.set(v, (indegree.get(v) ?? 0) + 1)
    }
  }
  const available = nodes.filter((n) => (indegree.get(n) ?? 0) === 0)
  const order: string[] = []
  const remaining = new Set(nodes)

  while (available.length) {
    available.sort((a, b) => (basePosition.get(a) ?? 0) - (basePosition.get(b) ?? 0))
    const pick = available.shift() as string
    order.push(pick)
    remaining.delete(pick)
    for (const v of adj.get(pick) ?? []) {
      if (!remaining.has(v)) continue
      const d = (indegree.get(v) ?? 0) - 1
      indegree.set(v, d)
      if (d === 0) available.push(v)
    }
  }
  return order
}

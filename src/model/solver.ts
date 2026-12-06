import {
  CONDUCTANCE,
  FAN_HEAD,
  FLOW_THRESHOLD,
  INTERIOR_IDS,
  NODES,
  OPENINGS,
  isExterior,
} from './data'
import type {
  Config,
  EdgeResult,
  FlowEdgeStatus,
  NodeId,
  OpeningState,
  RoomEdgeView,
  RoomResult,
  RoomStatus,
  Solution,
} from './types'

function sizeFactor(size: number): number {
  return Math.max(0.06, Math.min(1, Math.max(0, size) / 100))
}

export function conductanceFor(state: OpeningState, kind: 'window' | 'door'): number {
  if (!state.open) return 0
  return CONDUCTANCE[kind] * sizeFactor(state.size)
}

export function fanHeadFor(state: OpeningState, def: { hasFan: boolean }): number {
  if (!def.hasFan || !state.fanOn) return 0
  return FAN_HEAD * state.fanDir
}

function solveLinear(matrix: number[][], rhs: number[]): number[] | null {
  const n = matrix.length
  const a = matrix.map((row, i) => [...row, rhs[i]])
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r
    }
    if (Math.abs(a[pivot][col]) < 1e-9) return null
    if (pivot !== col) {
      const tmp = a[pivot]
      a[pivot] = a[col]
      a[col] = tmp
    }
    const pv = a[col][col]
    for (let c = col; c <= n; c++) a[col][c] /= pv
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const factor = a[r][col]
      if (Math.abs(factor) < 1e-12) continue
      for (let c = col; c <= n; c++) a[r][c] -= factor * a[col][c]
    }
  }
  return a.map((row) => row[n])
}

interface GraphEdge {
  id: string
  from: NodeId
  to: NodeId
  g: number
  fan: number
}

function buildOpenEdges(config: Config): Record<string, GraphEdge> {
  const edges: Record<string, GraphEdge> = {}
  for (const def of OPENINGS) {
    const state = config.openings[def.id]
    if (!state?.open) continue
    edges[def.id] = {
      id: def.id,
      from: def.from as NodeId,
      to: def.to as NodeId,
      g: conductanceFor(state, def.kind),
      fan: fanHeadFor(state, def),
    }
  }
  return edges
}

function findComponents(edges: Record<string, GraphEdge>): Map<string, NodeId[]> {
  const ids = Object.keys(NODES) as NodeId[]
  const adj = new Map<NodeId, NodeId[]>()
  for (const id of ids) adj.set(id, [])
  for (const e of Object.values(edges)) {
    adj.get(e.from)!.push(e.to)
    adj.get(e.to)!.push(e.from)
  }
  const comp = new Map<string, NodeId[]>()
  const seen = new Set<NodeId>()
  for (const id of ids) {
    if (seen.has(id)) continue
    const stack = [id]
    const members: NodeId[] = []
    seen.add(id)
    while (stack.length) {
      const cur = stack.pop()!
      members.push(cur)
      for (const nb of adj.get(cur)!) {
        if (!seen.has(nb)) {
          seen.add(nb)
          stack.push(nb)
        }
      }
    }
    comp.set(members.join('|'), members)
  }
  return comp
}

export function solve(config: Config): Solution {
  const openEdges = buildOpenEdges(config)
  const pressures: Record<string, number> = {}
  const exactPressures: Record<string, number> = {}
  for (const id of ['OW', 'OE', 'OS']) {
    pressures[id] = config.outside[id as 'OW' | 'OE' | 'OS']
    exactPressures[id] = pressures[id]
  }

  const components = Array.from(findComponents(openEdges).values())
  const disconnectedNodes = new Set<NodeId>()

  for (const members of components) {
    const interior = members.filter((m) => !isExterior(m))
    if (interior.length === 0) continue
    const exterior = members.filter((m) => isExterior(m))
    if (exterior.length === 0) {
      for (const m of interior) disconnectedNodes.add(m)
    }

    const index = new Map<NodeId, number>()
    interior.forEach((m, i) => index.set(m, i))
    const n = interior.length
    const M: number[][] = Array.from({ length: n }, () => Array(n).fill(0))
    const b: number[] = Array(n).fill(0)

    for (const e of Object.values(openEdges)) {
      if (!members.includes(e.from) || !members.includes(e.to)) continue
      const fromI = index.get(e.from)
      const toI = index.get(e.to)
      if (fromI !== undefined) M[fromI][fromI] += e.g
      if (toI !== undefined) M[toI][toI] += e.g
      if (fromI !== undefined && toI !== undefined) {
        M[fromI][toI] -= e.g
        M[toI][fromI] -= e.g
      }
      if (fromI !== undefined && toI === undefined) {
        b[fromI] += e.g * pressures[e.to]
      }
      if (toI !== undefined && fromI === undefined) {
        b[toI] += e.g * pressures[e.from]
      }
      if (fromI !== undefined) b[fromI] -= e.g * e.fan
      if (toI !== undefined) b[toI] += e.g * e.fan
    }

    if (exterior.length === 0) {
      // 无外侧接点：固定一个参考压力，解出组内压力场；该组净交换不可确认
      for (let c = 0; c < n; c++) M[0][c] = 0
      M[0][0] = 1
      b[0] = 0
    }

    const solved = solveLinear(M, b)
    if (solved) {
      interior.forEach((m, i) => {
        exactPressures[m] = solved[i]
      })
    } else {
      interior.forEach((m) => {
        exactPressures[m] = 0
      })
    }
  }

  const edges: Record<string, EdgeResult> = {}
  let maxFlow = 0

  for (const def of OPENINGS) {
    const state = config.openings[def.id] ?? { open: false, size: 0, fanOn: false, fanDir: 1 as const }
    const g = conductanceFor(state, def.kind)
    const fan = fanHeadFor(state, def)
    const pFrom = exactPressures[def.from] ?? 0
    const pTo = exactPressures[def.to] ?? 0
    const passiveDrive = pFrom - pTo
    let q = g * (passiveDrive + fan)
    let status: FlowEdgeStatus = 'flowing'

    const fromDisconnected = disconnectedNodes.has(def.from as NodeId)
    const toDisconnected = disconnectedNodes.has(def.to as NodeId)

    if (!state.open) {
      q = 0
      status = 'closed'
    } else if (fromDisconnected || toDisconnected) {
      q = 0
      status = 'unknown'
    } else if (Math.abs(q) < FLOW_THRESHOLD) {
      q = 0
      status = 'quiet'
    }

    const direction: 1 | -1 | 0 = q > 0 ? 1 : q < 0 ? -1 : 0
    if (status === 'flowing') maxFlow = Math.max(maxFlow, Math.abs(q))

    edges[def.id] = {
      def,
      q,
      direction,
      status,
      conductance: g,
      passiveDrive,
      fanHead: fan,
    }
  }

  const maxFlowSafe = Math.max(maxFlow, FLOW_THRESHOLD)
  const flowingNodes = new Set<NodeId>()
  for (const e of Object.values(edges)) {
    if (e.status === 'flowing') {
      flowingNodes.add(e.def.from as NodeId)
      flowingNodes.add(e.def.to as NodeId)
    }
  }
  const componentFlowing = new Set<NodeId>()
  for (const members of components) {
    if (members.some((m) => flowingNodes.has(m))) {
      for (const m of members) componentFlowing.add(m)
    }
  }
  const rooms: Record<string, RoomResult> = {}

  for (const nodeId of INTERIOR_IDS) {
    const incident = OPENINGS.filter((o) => o.from === nodeId || o.to === nodeId)
    const openIncident = incident.filter((o) => config.openings[o.id]?.open)
    const inflow: RoomEdgeView[] = []
    const outflow: RoomEdgeView[] = []
    let externalGross = 0
    let externalIn = 0
    let externalOut = 0


    for (const def of openIncident) {
      const e = edges[def.id]
      if (e.status === 'unknown') continue
      const other = def.from === nodeId ? def.to : def.from
      const signedIntoNode = def.from === nodeId ? -e.q : e.q
      const flowInto = Math.abs(signedIntoNode)
      if (flowInto < FLOW_THRESHOLD) continue
      const view: RoomEdgeView = {
        edgeId: def.id,
        name: def.name,
        direction: signedIntoNode >= 0 ? 'in' : 'out',
        q: flowInto,
        other: other as NodeId,
        otherName: NODES[other].name,
        status: e.status,
      }
      if (signedIntoNode >= 0) inflow.push(view)
      else outflow.push(view)
      if (isExterior(other)) {
        externalGross += flowInto
        if (signedIntoNode >= 0) externalIn += flowInto
        else externalOut += flowInto
      }
    }

    inflow.sort((a, b) => b.q - a.q)
    outflow.sort((a, b) => b.q - a.q)
    const totalIn = inflow.reduce((s, v) => s + v.q, 0)
    const totalOut = outflow.reduce((s, v) => s + v.q, 0)
    const residual = totalIn - totalOut
    const hasDirectExterior = openIncident.some((o) => isExterior(o.from === nodeId ? o.to : o.from))
    const maxIncident = Math.max(
      0,
      ...openIncident.filter((o) => edges[o.id].status !== 'unknown').map((o) => Math.abs(edges[o.id].q)),
    )

    let status: RoomStatus = 'flowing'
    let note = ''

    if (openIncident.length === 0) {
      status = 'isolated'
      note = '所有出入口均已关闭，本间没有可确认的流向。'
    } else if (disconnectedNodes.has(nodeId)) {
      status = 'disconnected'
      note = '这一点所在的一组房间不与任何外侧节点相连，组内净流向不可确认。'
    } else if (
      externalIn >= FLOW_THRESHOLD &&
      externalOut >= FLOW_THRESHOLD &&
      Math.abs(externalIn - externalOut) <= FLOW_THRESHOLD &&
      totalIn >= FLOW_THRESHOLD &&
      totalOut >= FLOW_THRESHOLD
    ) {
      status = 'cancelled'
      note = '两股方向相反的气流在本间进出相互抵消：送入与排出都非零，对外净交换约为 0。'
    } else if (maxIncident < FLOW_THRESHOLD && !componentFlowing.has(nodeId)) {
      status = 'quiet'
      note = '整组房间都与外侧压力相当，送入与排出都约为 0；画面以安静状态表示。'
    } else if (maxIncident < FLOW_THRESHOLD && !hasDirectExterior) {
      status = 'noExterior'
      note = '本间没有直接对外的开口，也不在这条已确认气流的路径上；没有可确认的净流。'
    } else if (maxIncident < FLOW_THRESHOLD) {
      status = 'quiet'
      note = '两侧压力相当，送入与排出都约为 0；画面以安静状态表示。'
    } else {
      status = 'flowing'
      note = hasDirectExterior
        ? '有明确流向：送入与排出总量守恒。'
        : '有明确流向：不直接接外，经由相邻房间间接交换。'
    }

    rooms[nodeId] = {
      nodeId: nodeId as NodeId,
      status,
      pressure: Math.round((exactPressures[nodeId] ?? 0) * 10) / 10,
      totalIn,
      totalOut,
      residual,
      inflow,
      outflow,
      externalGross,
      externalNet: Math.abs(externalIn - externalOut),
      componentHasExterior: !disconnectedNodes.has(nodeId),
      hasDirectExterior,
      note,
    }
  }

  const displayPressures: Record<string, number> = {}
  for (const [id, value] of Object.entries(pressures)) displayPressures[id] = Math.round(value * 10) / 10
  return { edges, rooms, pressures: displayPressures, maxFlow: maxFlowSafe, threshold: FLOW_THRESHOLD }
}

export function formatFlow(q: number, threshold = FLOW_THRESHOLD): string {
  if (Math.abs(q) < threshold) return '0.0'
  if (Math.abs(q) >= 100) return q.toFixed(0)
  return q.toFixed(1)
}

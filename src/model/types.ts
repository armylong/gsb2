export type NodeId = 'OW' | 'OE' | 'OS' | 'A' | 'B' | 'C' | 'L' | 'M'
export type ExteriorId = 'OW' | 'OE' | 'OS'
export type NodeKind = 'outside' | 'room' | 'corridor'

export interface PlanNode {
  id: NodeId
  name: string
  short: string
  kind: NodeKind
  rect?: { x: number; y: number; w: number; h: number }
  cx?: number
  cy?: number
  r?: number
  tone?: string
}

export type OpeningKind = 'window' | 'door'

export interface OpeningDef {
  id: string
  name: string
  short: string
  kind: OpeningKind
  from: NodeId
  to: NodeId
  pts: Array<[number, number]>
  hasFan: boolean
  labelAt: [number, number]
  anchor: 'start' | 'middle' | 'end'
  gate: [number, number]
  fanAt?: [number, number]
}

export interface OpeningState {
  open: boolean
  size: number
  fanOn: boolean
  fanDir: 1 | -1
}

export interface Config {
  outside: Record<ExteriorId, number>
  openings: Record<string, OpeningState>
}

export type FlowEdgeStatus = 'flowing' | 'quiet' | 'closed' | 'unknown'

export interface EdgeResult {
  def: OpeningDef
  q: number
  direction: 1 | -1 | 0
  status: FlowEdgeStatus
  conductance: number
  passiveDrive: number
  fanHead: number
}

export type RoomStatus =
  | 'flowing'
  | 'quiet'
  | 'cancelled'
  | 'isolated'
  | 'disconnected'
  | 'noExterior'

export interface RoomEdgeView {
  edgeId: string
  name: string
  direction: 'in' | 'out'
  q: number
  other: NodeId
  otherName: string
  status: FlowEdgeStatus
}

export interface RoomResult {
  nodeId: NodeId
  status: RoomStatus
  pressure: number
  totalIn: number
  totalOut: number
  residual: number
  inflow: RoomEdgeView[]
  outflow: RoomEdgeView[]
  externalGross: number
  externalNet: number
  componentHasExterior: boolean
  hasDirectExterior: boolean
  note: string
}

export interface Solution {
  edges: Record<string, EdgeResult>
  rooms: Record<string, RoomResult>
  pressures: Record<string, number>
  maxFlow: number
  threshold: number
}

export interface DirectChange {
  id: string
  kind: 'opening' | 'outside'
  label: string
  before: string
  after: string
}

export interface AffectedNode {
  nodeId: NodeId
  depth: number
  reach: boolean
  baseStatus: RoomStatus | null
  nowStatus: RoomStatus | null
  baseIn: number | null
  nowIn: number | null
}

export interface EdgeChange {
  edgeId: string
  name: string
  baseQ: number
  nowQ: number
  baseStatus: FlowEdgeStatus
  nowStatus: FlowEdgeStatus
  direct: boolean
}

export interface Comparison {
  directEdgeIds: string[]
  changedEdgeIds: string[]
  propagatedEdgeIds: string[]
  directChanges: DirectChange[]
  affected: AffectedNode[]
  edgeChanges: EdgeChange[]
  hasBaseline: boolean
}

export interface ScenarioStep {
  label: string
  hint: string
  apply: (config: Config) => Config
}

export interface Scenario {
  id: string
  index: string
  name: string
  tagline: string
  description: string
  config: Config
  step?: ScenarioStep
  watch: string
}

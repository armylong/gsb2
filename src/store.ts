import { reactive } from 'vue'
import { firstBlocker, planHits } from './geometry'
import type { BlockResult, Scenery, Seat, SeatConfig, Target, Vec3 } from './types'

export const STAGE = { width: 10, depth: 6 }

let uid = 0
export function nextId(prefix: string): string {
  return `${prefix}-${++uid}-${Date.now().toString(36)}`
}

export interface AppState {
  seats: Seat[]
  sceneries: Scenery[]
  targets: Target[]
  seatConfig: SeatConfig
  selectedSeatId: string | null
  selectedTargetId: string | null
  selectedSceneryId: string | null
  compareMode: boolean
  compareSeatIds: string[]
  /** 冻结的布景快照; null 表示未冻结 */
  baseline: Scenery[] | null
  /** 缓存失效版本号, 组件据此重算 */
  visVersion: number
  /** 上一次布景移动触发的增量重算统计 */
  lastUpdate: { movedName: string; recomputed: number; skipped: number } | null
}

export const state: AppState = reactive({
  seats: [],
  sceneries: [],
  targets: [],
  seatConfig: {
    rows: 4,
    perRow: 7,
    seatSpacing: 0.9,
    rowSpacing: 1.0,
    firstRowGap: 1.2,
    riserStep: 0.18,
    baseFloorZ: 0,
    eyeAboveFloor: 1.15,
    centerX: 5,
  },
  selectedSeatId: null,
  selectedTargetId: null,
  selectedSceneryId: null,
  compareMode: false,
  compareSeatIds: [],
  baseline: null,
  visVersion: 0,
  lastUpdate: null,
})

export function eyeOf(seat: Seat): Vec3 {
  return { x: seat.x, y: seat.y, z: seat.floorZ + seat.eyeAboveFloor }
}

export function buildSeats(cfg: SeatConfig): Seat[] {
  const seats: Seat[] = []
  const rowWidth = (cfg.perRow - 1) * cfg.seatSpacing
  for (let r = 0; r < cfg.rows; r++) {
    for (let n = 0; n < cfg.perRow; n++) {
      const x = cfg.centerX - rowWidth / 2 + n * cfg.seatSpacing
      const y = STAGE.depth + cfg.firstRowGap + r * cfg.rowSpacing
      seats.push({
        id: `r${r + 1}s${n + 1}`,
        row: r + 1,
        num: n + 1,
        label: `${r + 1}排${n + 1}号`,
        x,
        y,
        floorZ: cfg.baseFloorZ + r * cfg.riserStep,
        eyeAboveFloor: cfg.eyeAboveFloor,
      })
    }
  }
  return seats
}

// ---------- 可见性缓存: 移动一块板只重算受影响的 (座位,目标) 对 ----------

const cache = new Map<string, BlockResult>()
/** 每对 (座位,目标) 的候选布景: 平面线段曾与该布景 footprint 相交 */
const candidates = new Map<string, Set<string>>()

function key(seatId: string, targetId: string): string {
  return `${seatId}|${targetId}`
}

function computePair(seat: Seat, target: Target, sceneries: Scenery[]): BlockResult {
  const eye = eyeOf(seat)
  const t: Vec3 = { x: target.x, y: target.y, z: target.z }
  const cand = new Set<string>()
  for (const s of sceneries) {
    if (planHits(eye, t, s)) cand.add(s.id)
  }
  candidates.set(key(seat.id, target.id), cand)
  return firstBlocker(eye, t, sceneries)
}

export function visibility(seat: Seat, target: Target): BlockResult {
  // 依赖 state.visVersion 的调用方会在失效后重新走到这里
  const k = key(seat.id, target.id)
  let r = cache.get(k)
  if (!r) {
    r = computePair(seat, target, state.sceneries)
    cache.set(k, r)
  }
  return r
}

export function invalidateAll(): void {
  cache.clear()
  candidates.clear()
  state.visVersion++
}

/** 布景 s 移动/修改后, 只重算「线段扫过它旧位置或新位置」的 (座位,目标) 对 */
export function onSceneryChanged(s: Scenery, oldFootprint: { x: number; y: number; w: number; d: number } | null): void {
  let recomputed = 0
  let skipped = 0
  const oldS: Scenery = oldFootprint ? { ...s, ...oldFootprint } : s
  for (const seat of state.seats) {
    const eye = eyeOf(seat)
    for (const target of state.targets) {
      const k = key(seat.id, target.id)
      const wasCandidate = candidates.get(k)?.has(s.id) ?? false
      const t: Vec3 = { x: target.x, y: target.y, z: target.z }
      const isCandidate = planHits(eye, t, s) || (oldFootprint !== null && planHits(eye, t, oldS))
      if (wasCandidate || isCandidate || !cache.has(k)) {
        cache.delete(k)
        recomputed++
      } else {
        skipped++
      }
    }
  }
  state.lastUpdate = { movedName: s.name, recomputed, skipped }
  state.visVersion++
}

// ---------- 冻结 / 对比 ----------

export interface ChangeItem {
  seatId: string
  seatLabel: string
  targetId: string
  targetName: string
  kind: 'gained' | 'lost'
  before: BlockResult
  now: BlockResult
}

let baselineResults = new Map<string, BlockResult>()

export function freezeBaseline(): void {
  state.baseline = state.sceneries.map((s) => ({ ...s }))
  baselineResults = new Map()
  for (const seat of state.seats) {
    for (const target of state.targets) {
      baselineResults.set(key(seat.id, target.id), computePair(seat, target, state.baseline))
    }
  }
}

export function clearBaseline(): void {
  state.baseline = null
  baselineResults = new Map()
}

export function baselineVisibility(seat: Seat, target: Target): BlockResult | null {
  return baselineResults.get(key(seat.id, target.id)) ?? null
}

export function computeChanges(): ChangeItem[] {
  if (!state.baseline) return []
  const changes: ChangeItem[] = []
  for (const seat of state.seats) {
    for (const target of state.targets) {
      const before = baselineResults.get(key(seat.id, target.id))
      const now = visibility(seat, target)
      if (!before) continue
      if (before.blocked !== now.blocked) {
        changes.push({
          seatId: seat.id,
          seatLabel: seat.label,
          targetId: target.id,
          targetName: target.name,
          kind: before.blocked ? 'gained' : 'lost',
          before,
          now,
        })
      }
    }
  }
  return changes
}

// ---------- 座位/布景操作 ----------

export function applyPreset(p: { seatConfig: SeatConfig; sceneries: Scenery[]; targets: Target[] }): void {
  state.seatConfig = { ...p.seatConfig }
  state.seats = buildSeats(state.seatConfig)
  state.sceneries = p.sceneries.map((s) => ({ ...s }))
  state.targets = p.targets.map((t) => ({ ...t }))
  state.selectedSeatId = null
  state.selectedSceneryId = null
  state.selectedTargetId = state.targets[0]?.id ?? null
  state.compareSeatIds = []
  state.lastUpdate = null
  clearBaseline()
  invalidateAll()
}

export function regenerateSeats(): void {
  state.seats = buildSeats(state.seatConfig)
  state.compareSeatIds = []
  state.selectedSeatId = null
  invalidateAll()
  if (state.baseline) freezeBaseline() // 座位变了, 冻结结果重算
}

export function selectSeat(id: string): void {
  if (state.compareMode) {
    const i = state.compareSeatIds.indexOf(id)
    if (i >= 0) state.compareSeatIds.splice(i, 1)
    else state.compareSeatIds.push(id)
  }
  state.selectedSeatId = id
}

export function addScenery(): void {
  const s: Scenery = {
    id: nextId('sc'),
    name: `布景${state.sceneries.length + 1}`,
    x: 3,
    y: 3,
    w: 2,
    d: 0.4,
    h: 1.2,
    color: '#c98a4b',
  }
  state.sceneries.push(s)
  state.selectedSceneryId = s.id
  invalidateAll()
}

export function removeScenery(id: string): void {
  const i = state.sceneries.findIndex((s) => s.id === id)
  if (i >= 0) state.sceneries.splice(i, 1)
  if (state.selectedSceneryId === id) state.selectedSceneryId = null
  invalidateAll()
}

export function updateSceneryGeometry(s: Scenery, oldFootprint: { x: number; y: number; w: number; d: number } | null): void {
  onSceneryChanged(s, oldFootprint)
}

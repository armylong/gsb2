// 以时间容差辅助的配对：候选枚举 + 贪心一对一匹配 + 候选竞争信息。

import type { Converted, PairLink, RawEvent } from './types'
import { uid } from './util'

export interface PairGap {
  pair: PairLink
  a: RawEvent
  b: RawEvent
  pa: number | null
  pb: number | null
  /** 钟 A 换算位置 - 钟 B 换算位置（秒）。 */
  gap: number | null
  absGap: number | null
  withinTol: boolean
}

/** 计算一条配对在当前换算下的偏差与容差状态。 */
export function measurePair(
  pair: PairLink,
  eventsById: Map<string, RawEvent>,
  convByEvent: Map<string, Converted>,
  tolerance: number,
): PairGap | null {
  const a = eventsById.get(pair.aId)
  const b = eventsById.get(pair.bId)
  if (!a || !b) return null
  const pa = convByEvent.get(a.id)?.ref ?? null
  const pb = convByEvent.get(b.id)?.ref ?? null
  const gap = pa !== null && pb !== null ? pa - pb : null
  const absGap = gap === null ? null : Math.abs(gap)
  return {
    pair,
    a,
    b,
    pa,
    pb,
    gap,
    absGap,
    withinTol: absGap === null ? false : absGap <= tolerance + 1e-9,
  }
}

export function measureAll(
  pairs: PairLink[],
  eventsById: Map<string, RawEvent>,
  convByEvent: Map<string, Converted>,
  tolerance: number,
): Map<string, PairGap> {
  const map = new Map<string, PairGap>()
  for (const p of pairs) {
    const m = measurePair(p, eventsById, convByEvent, tolerance)
    if (m) map.set(p.id, m)
  }
  return map
}

export interface Candidate {
  event: RawEvent
  converted: Converted
  /** 选中事件位置 - 候选位置。 */
  delta: number
  absDelta: number
  withinTol: boolean
  /** 候选当前已有的配对（若被占用）。 */
  occupiedBy?: PairLink
  occupiedPartner?: RawEvent
}

/**
 * 枚举某事件在对侧钟上的候选，按时间距离升序。
 * windowSec 控制候选窗口（默认给容差的 4 倍且不少于 120s，便于看清被挤掉的候选）。
 */
export function candidatesFor(
  selected: RawEvent,
  opposite: RawEvent[],
  eventsById: Map<string, RawEvent>,
  convByEvent: Map<string, Converted>,
  pairs: PairLink[],
  tolerance: number,
  windowSec?: number,
): Candidate[] {
  const selRef = convByEvent.get(selected.id)?.ref ?? null
  const window = windowSec ?? Math.max(tolerance * 4, 120)
  const pairOfEvent = new Map<string, PairLink>()
  for (const p of pairs) {
    pairOfEvent.set(p.aId, p)
    pairOfEvent.set(p.bId, p)
  }

  const out: Candidate[] = []
  for (const cand of opposite) {
    const c = convByEvent.get(cand.id)
    if (!c || c.ref === null || selRef === null) continue
    const delta = selRef - c.ref
    const absDelta = Math.abs(delta)
    if (absDelta > window) continue
    const occPair = pairOfEvent.get(cand.id)
    let occupiedPartner: RawEvent | undefined
    if (occPair) {
      const partnerId = occPair.aId === cand.id ? occPair.bId : occPair.aId
      occupiedPartner = eventsById.get(partnerId)
    }
    out.push({
      event: cand,
      converted: c,
      delta,
      absDelta,
      withinTol: absDelta <= tolerance + 1e-9,
      occupiedBy: occPair,
      occupiedPartner,
    })
  }
  return out.sort((x, y) => x.absDelta - y.absDelta || x.event.id.localeCompare(y.event.id))
}

/** 全局容差辅助配对：在容差内按偏差从小到大做一对一贪心匹配。 */
export function autoMatchPairs(
  eventsA: RawEvent[],
  eventsB: RawEvent[],
  convByEvent: Map<string, Converted>,
  tolerance: number,
  opts: { keepManual?: PairLink[] } = {},
): PairLink[] {
  const occupied = new Set<string>()
  const result: PairLink[] = []
  for (const m of opts.keepManual ?? []) {
    result.push(m)
    occupied.add(m.aId)
    occupied.add(m.bId)
  }

  interface Edge {
    a: RawEvent
    b: RawEvent
    gap: number
  }
  const edges: Edge[] = []
  for (const a of eventsA) {
    if (occupied.has(a.id)) continue
    const ra = convByEvent.get(a.id)?.ref ?? null
    if (ra === null) continue
    for (const b of eventsB) {
      if (occupied.has(b.id)) continue
      const rb = convByEvent.get(b.id)?.ref ?? null
      if (rb === null) continue
      const gap = ra - rb
      if (Math.abs(gap) <= tolerance + 1e-9) edges.push({ a, b, gap })
    }
  }
  edges.sort((x, y) => Math.abs(x.gap) - Math.abs(y.gap) || x.a.id.localeCompare(y.a.id) || x.b.id.localeCompare(y.b.id))

  for (const e of edges) {
    if (occupied.has(e.a.id) || occupied.has(e.b.id)) continue
    occupied.add(e.a.id)
    occupied.add(e.b.id)
    result.push({ id: uid('pair'), aId: e.a.id, bId: e.b.id, source: 'auto', reviewed: false, createdAt: Date.now() })
  }
  return result
}

/** 人工改配：建立一对一配对，返回新的完整配对列表与被解除的旧配对。 */
export function manualPair(
  aId: string,
  bId: string,
  pairs: PairLink[],
): { next: PairLink[]; pair: PairLink; displaced: PairLink[] } {
  const displaced = pairs.filter((p) => p.aId === aId || p.bId === bId)
  const rest = pairs.filter((p) => !displaced.includes(p))
  const pair: PairLink = { id: uid('pair'), aId, bId, source: 'manual', reviewed: true, createdAt: Date.now() }
  return { next: [...rest, pair], pair, displaced }
}

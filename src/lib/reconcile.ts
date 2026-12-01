import type {
  EventDecision,
  PairState,
  PairSuggestion,
  PairStatus,
  ResolvedEvent,
  Settings,
  StationEvent,
  TimeCandidate,
} from '../types'
import {
  findSpanForWall,
  formatOffset,
  formatWall,
  getOffsetMinutes,
  zonedParts,
  wallToUtcCandidates,
} from './time'

/** 时区解释设置的指纹：只在「解释时区」变化时使旧确认失效；容差变化另行判定 */
export function settingsFingerprint(s: Pick<Settings, 'zoneA' | 'zoneB'>): string {
  return JSON.stringify([s.zoneA, s.zoneB])
}

const CANDIDATE_LABEL: Record<TimeCandidate['kind'], string> = {
  explicit: '记录自带时间戳',
  single: '钟面唯一映射',
  'ambiguous-earlier': '第一次经过该钟点（换钟前）',
  'ambiguous-later': '第二次经过该钟点（换钟后）',
  correction: '人工补正时刻',
}

/** 把一条原始事件按指定站点时区解析为 0/1/2 个真实候选 */
export function resolveEvent(event: StationEvent, zone: string): ResolvedEvent {
  if (event.notation !== 'naive-clock' || !event.wall) {
    const utcMs = event.explicitUtcMs ?? Date.parse(event.raw)
    const p = zonedParts(utcMs, zone)
    const off = getOffsetMinutes(utcMs, zone)
    const isUtc = event.notation === 'utc-timestamp'
    const candidate: TimeCandidate = {
      key: `${event.id}#explicit`,
      eventId: event.id,
      utcMs,
      offsetMin: off,
      wall: p,
      zoneAbbr: p.abbr,
      kind: 'explicit',
      recordOffsetMin: event.explicitOffsetMin,
      label: isUtc ? '统一时间戳（UTC，唯一确定）' : `带偏移时间戳（原戳 ${formatOffset(event.explicitOffsetMin ?? 0)}）`,
    }
    return {
      event,
      zone,
      status: 'ok',
      candidates: [candidate],
      summary: isUtc ? '原始记录是 UTC 统一时间，时刻唯一确定' : '原始记录自带时区偏移，时刻唯一确定',
    }
  }

  const wall = event.wall
  const rawCandidates = wallToUtcCandidates(wall, zone)

  if (rawCandidates.length === 0) {
    const gap = findSpanForWall(zone, wall, 'gap')
    const gapText = gap
      ? `${formatWall(gap.wallStart, false)}–${formatWall(gap.wallEnd, false)}`
      : '换钟缺口'
    return {
      event,
      zone,
      status: 'invalid',
      candidates: [],
      gapSpan: gap,
      summary: `钟面 ${formatWall(wall)} 在 ${zone} 从未出现，落在春令前拨跳过的 ${gapText} 区间，需人工补正`,
    }
  }

  const candidates: TimeCandidate[] = rawCandidates.map((c, i) => {
    const p = zonedParts(c.utcMs, zone)
    const kind: TimeCandidate['kind'] =
      rawCandidates.length === 1
        ? 'single'
        : i === 0
          ? 'ambiguous-earlier'
          : 'ambiguous-later'
    return {
      key: `${event.id}#${i}`,
      eventId: event.id,
      utcMs: c.utcMs,
      offsetMin: c.offsetMin,
      wall: p,
      zoneAbbr: p.abbr,
      kind,
      label: `${CANDIDATE_LABEL[kind]} · ${p.abbr} ${formatOffset(c.offsetMin)}`,
    }
  })

  if (rawCandidates.length === 2) {
    const overlap = findSpanForWall(zone, wall, 'overlap')
    return {
      event,
      zone,
      status: 'ambiguous',
      candidates,
      overlapSpan: overlap,
      summary: `钟面 ${formatWall(wall)} 因回拨重复出现，对应两个相隔 1 小时的真实时刻，需由核对者选定`,
    }
  }

  return {
    event,
    zone,
    status: 'ok',
    candidates,
    summary: `钟面 ${formatWall(wall)} 在 ${zone} 唯一映射到真实时刻`,
  }
}

/** 事件实际参与配对的候选：无效事件在人工补正后用补正时刻作为候选 */
export function effectiveCandidates(
  resolved: ResolvedEvent,
  decision?: EventDecision,
): TimeCandidate[] {
  if (resolved.status === 'invalid' && decision?.type === 'correct' && decision.correctionUtcMs != null) {
    const utcMs = decision.correctionUtcMs
    const p = zonedParts(utcMs, resolved.zone)
    return [
      {
        key: `${resolved.event.id}#correction`,
        eventId: resolved.event.id,
        utcMs,
        offsetMin: getOffsetMinutes(utcMs, resolved.zone),
        wall: p,
        zoneAbbr: p.abbr,
        kind: 'correction',
        label: `人工补正时刻 · ${decision.correctionNote ?? '已补正'}`,
      },
    ]
  }
  return resolved.candidates
}

export function pairIdOf(aKey: string, bKey: string): string {
  return `${aKey}|${bKey}`
}

interface PairNode {
  event: StationEvent
  candidate: TimeCandidate
}

/**
 * 按「实际相隔多久」配对两组站点事件：
 * 同一段（同一个换钟窗口）内，甲站每个候选与乙站每个候选比较绝对时刻差，
 * 落在容差内即生成一条建议；一个候选可命中多条，全部保留。
 */
export function buildSuggestions(
  events: StationEvent[],
  resolutions: Map<string, ResolvedEvent>,
  decisions: Record<string, EventDecision>,
  toleranceMin: number,
): PairSuggestion[] {
  const segments = [...new Set(events.map((e) => e.segmentId))]
  const suggestions: PairSuggestion[] = []

  for (const segmentId of segments) {
    const aNodes: PairNode[] = []
    const bNodes: PairNode[] = []
    for (const e of events) {
      if (e.segmentId !== segmentId) continue
      const resolved = resolutions.get(e.id)
      if (!resolved) continue
      const nodes = effectiveCandidates(resolved, decisions[e.id]).map((candidate) => ({ event: e, candidate }))
      if (e.siteId === 'A') aNodes.push(...nodes)
      else bNodes.push(...nodes)
    }

    for (const a of aNodes) {
      for (const b of bNodes) {
        const diffMs = Math.abs(a.candidate.utcMs - b.candidate.utcMs)
        const distanceMin = Math.round((diffMs / 60000) * 10) / 10
        if (distanceMin > toleranceMin + 1e-9) continue
        suggestions.push({
          id: pairIdOf(a.candidate.key, b.candidate.key),
          segmentId,
          aEventId: a.event.id,
          bEventId: b.event.id,
          aKey: a.candidate.key,
          bKey: b.candidate.key,
          aUtcMs: a.candidate.utcMs,
          bUtcMs: b.candidate.utcMs,
          distanceMin,
          aMatchCount: 0,
          bMatchCount: 0,
        })
      }
    }
  }

  const aCounts = new Map<string, number>()
  const bCounts = new Map<string, number>()
  for (const s of suggestions) {
    aCounts.set(s.aKey, (aCounts.get(s.aKey) ?? 0) + 1)
    bCounts.set(s.bKey, (bCounts.get(s.bKey) ?? 0) + 1)
  }
  for (const s of suggestions) {
    s.aMatchCount = aCounts.get(s.aKey) ?? 1
    s.bMatchCount = bCounts.get(s.bKey) ?? 1
  }
  suggestions.sort((x, y) =>
    x.segmentId === y.segmentId
      ? x.distanceMin - y.distanceMin || x.aUtcMs - y.aUtcMs
      : x.segmentId < y.segmentId ? -1 : 1,
  )
  return suggestions
}

export interface PairRowView {
  pairId: string
  suggestion: PairSuggestion | null
  state: PairState | null
  status: PairStatus
  stale: boolean
  staleReasons: string[]
  distanceMin: number
  multi: boolean
  aEventId: string
  bEventId: string
  aKey: string
  bKey: string
  aUtcMs: number
  bUtcMs: number
  segmentId: string
}

function eventIdFromKey(key: string): string {
  return key.split('#')[0]
}

/** 把实时建议与人工确认状态合并，并判定旧确认在新设置下是否仍然有效 */
export function buildPairRows(
  suggestions: PairSuggestion[],
  states: Record<string, PairState>,
  fingerprint: string,
  toleranceMin: number,
): PairRowView[] {
  const rows: PairRowView[] = suggestions.map((s) => {
    const state = states[s.id] ?? null
    const staleReasons: string[] = []
    if (state && state.status === 'confirmed') {
      if (state.fingerprint !== fingerprint) staleReasons.push('确认之后解释时区设置被修改')
      if (Math.abs(state.aUtcMs - s.aUtcMs) > 0 || Math.abs(state.bUtcMs - s.bUtcMs) > 0) {
        staleReasons.push('候选对应的实际时刻已随时区设置变化')
      }
    }
    return {
      pairId: s.id,
      suggestion: s,
      state,
      status: state?.status ?? 'suggested',
      stale: staleReasons.length > 0,
      staleReasons,
      distanceMin: s.distanceMin,
      multi: s.aMatchCount > 1 || s.bMatchCount > 1,
      aEventId: s.aEventId,
      bEventId: s.bEventId,
      aKey: s.aKey,
      bKey: s.bKey,
      aUtcMs: s.aUtcMs,
      bUtcMs: s.bUtcMs,
      segmentId: s.segmentId,
    }
  })

  // 已存储但当前不再产生的配对（容差收窄 / 时区改动导致候选变化）
  const liveIds = new Set(suggestions.map((s) => s.id))
  for (const ps of Object.values(states)) {
    if (liveIds.has(ps.pairId)) continue
    const [aKey, bKey] = ps.pairId.split('|')
    const distanceMin = Math.round((Math.abs(ps.aUtcMs - ps.bUtcMs) / 60000) * 10) / 10
    const staleReasons: string[] = []
    if (ps.status === 'confirmed') {
      if (ps.fingerprint !== fingerprint) staleReasons.push('确认之后解释时区设置被修改')
      if (distanceMin > toleranceMin) {
        staleReasons.push(`相隔 ${distanceMin} 分钟，已超出当前容差 ${toleranceMin} 分钟`)
      } else {
        staleReasons.push('该候选组合在当前时区解释下已不再生成')
      }
    }
    rows.push({
      pairId: ps.pairId,
      suggestion: null,
      state: ps,
      status: ps.status,
      stale: ps.status === 'confirmed' && staleReasons.length > 0,
      staleReasons,
      distanceMin,
      multi: false,
      aEventId: eventIdFromKey(aKey ?? ''),
      bEventId: eventIdFromKey(bKey ?? ''),
      aKey: aKey ?? '',
      bKey: bKey ?? '',
      aUtcMs: ps.aUtcMs,
      bUtcMs: ps.bUtcMs,
      segmentId: 'unknown',
    })
  }

  return rows
}

/** 人工决定在当前解析结果下的有效性问题（指纹不一致由调用方补充） */
export function decisionIssues(decision: EventDecision, resolved: ResolvedEvent): string[] {
  const issues: string[] = []
  if (decision.type === 'choose') {
    const exists = resolved.candidates.some((c) => c.key === decision.chosenCandidateKey)
    if (!exists) issues.push('所选候选在当前时区解释下已不存在，请重新选择')
  } else if (decision.type === 'correct') {
    if (resolved.status !== 'invalid') {
      issues.push('该原始记录在当前时区解释下已不是无效时间，原补正前提变化，请复核')
    }
  }
  return issues
}

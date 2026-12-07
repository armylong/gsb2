// 把工作台状态换算成 TimelineChart 所需的纯视图模型（主图与固定快照共用）。

import type { AppState, ClockId, RawEvent, TimelineSnapshot } from './types'
import type { ConversionBundle } from './calibration'
import { calibrationIssues, kindLabel } from './calibration'
import type { PairGap } from './pairing'
import { formatDelta, formatTime } from './time'

export interface ChartTipLine {
  k: string
  v: string
}

export interface ChartMark {
  id: string
  clock: ClockId
  time: number | null
  kind: 'interp' | 'extrap' | 'none'
  title: string
  lines: ChartTipLine[]
}

export interface ChartLink {
  id: string
  aId: string
  bId: string
  gap: number | null
  withinTol: boolean
  source: 'auto' | 'manual'
  reviewed: boolean
  selected: boolean
  title: string
  lines: ChartTipLine[]
}

export interface ChartCalib {
  id: string
  time: number
  label: string
  aConflict: boolean
  bConflict: boolean
  lines: ChartTipLine[]
}

export interface ChartGhostSet {
  id: string
  color: string
  marks: { id: string; clock: ClockId; time: number | null }[]
  links: { id: string; aId: string; bId: string }[]
}

export interface ChartModel {
  marks: ChartMark[]
  links: ChartLink[]
  calibs: ChartCalib[]
  ghosts: ChartGhostSet[]
}

function tagText(tag: RawEvent['sampleTag']): string {
  if (tag === 'duplicate') return '样例注入：重复上报'
  if (tag === 'early-out') return '样例注入：校准点之前的读数'
  if (tag === 'late-out') return '样例注入：校准点之后的读数'
  return ''
}

function calibView(groups: AppState['groups'], conflictGroupIds: Set<string>): ChartCalib[] {
  return groups.map((g, i) => ({
    id: g.id,
    time: g.refTime,
    label: `对时 ${i + 1}`,
    aConflict: calibrationIssues(groups)
      .filter((it) => it.clock === 'A')
      .some((it) => it.groupIds.includes(g.id)),
    bConflict: calibrationIssues(groups)
      .filter((it) => it.clock === 'B')
      .some((it) => it.groupIds.includes(g.id)),
    lines: [
      { k: '组号', v: `第 ${i + 1} 组${g.note ? `（${g.note}）` : ''}` },
      { k: '共同参考时刻', v: formatTime(g.refTime) },
      { k: '钟 A 盘面读数', v: g.aReading === null ? '未记录' : formatTime(g.aReading) },
      { k: '钟 B 盘面读数', v: g.bReading === null ? '未记录' : formatTime(g.bReading) },
      ...(conflictGroupIds.has(g.id)
        ? [{ k: '校准状态', v: '存在时序倒挂/冲突，见校准面板标红项' }]
        : []),
    ],
  }))
}

export function buildLiveChart(
  state: AppState,
  bundle: ConversionBundle,
  gaps: Map<string, PairGap>,
  overlaySnapshots: TimelineSnapshot[],
): ChartModel {
  const pairByEvent = new Map<string, (typeof state.pairs)[number]>()
  for (const p of state.pairs) {
    pairByEvent.set(p.aId, p)
    pairByEvent.set(p.bId, p)
  }

  const marks: ChartMark[] = state.events.map((e) => {
    const c = bundle.byEvent.get(e.id)
    const pair = pairByEvent.get(e.id)
    const lines: ChartTipLine[] = [
      { k: '钟别', v: `练习钟 ${e.clock}` },
      { k: '原始读数', v: formatTime(e.reading, 1) },
      { k: '换算参考时刻', v: c?.ref !== null && c?.ref !== undefined ? formatTime(c.ref, 1) : '无法换算' },
      { k: '换算方式', v: c ? kindLabel(c.kind) : '—' },
    ]
    if (e.sampleTag) lines.push({ k: '样例标记', v: tagText(e.sampleTag) })
    if (e.note && !e.sampleTag) lines.push({ k: '备注', v: e.note })
    lines.push({
      k: '配对状态',
      v: pair ? (pair.reviewed ? '已核对' : '待核对') : '未配对',
    })
    return {
      id: e.id,
      clock: e.clock,
      time: c?.ref ?? null,
      kind: c?.kind ?? 'none',
      title: `钟 ${e.clock} · 原读数 ${formatTime(e.reading, 1)}`,
      lines,
    }
  })

  const links: ChartLink[] = state.pairs.map((p) => {
    const g = gaps.get(p.id)
    const a = state.events.find((e) => e.id === p.aId)
    const b = state.events.find((e) => e.id === p.bId)
    const ca = bundle.byEvent.get(p.aId)
    const cb = bundle.byEvent.get(p.bId)
    const lines: ChartTipLine[] = [
      { k: '配对方式', v: p.source === 'manual' ? '人工选择' : '容差辅助建议' },
      { k: '核对状态', v: p.reviewed ? '已核对（进入导出）' : '待核对' },
      {
        k: '钟 A / B 原读数',
        v: `${a ? formatTime(a.reading, 1) : '?'} / ${b ? formatTime(b.reading, 1) : '?'}`,
      },
      {
        k: '两侧换算时刻',
        v: `${ca?.ref != null ? formatTime(ca.ref, 1) : '—'} / ${cb?.ref != null ? formatTime(cb.ref, 1) : '—'}`,
      },
      { k: '当前偏差', v: g?.gap != null ? formatDelta(g.gap) : '—' },
      { k: '容差', v: `±${state.tolerance}s · ${g?.withinTol ? '在容差内' : '超出容差'}` },
    ]
    return {
      id: p.id,
      aId: p.aId,
      bId: p.bId,
      gap: g?.gap ?? null,
      withinTol: g?.withinTol ?? false,
      source: p.source,
      reviewed: p.reviewed,
      selected: state.selectedPairId === p.id,
      title: `${p.source === 'manual' ? '人工配对' : '辅助配对'} · ${p.reviewed ? '已核对' : '待核对'}`,
      lines,
    }
  })

  const issueGroupIds = new Set<string>()
  for (const it of calibrationIssues(state.groups)) it.groupIds.forEach((id) => issueGroupIds.add(id))

  const ghosts: ChartGhostSet[] = overlaySnapshots.map((s) => ({
    id: s.id,
    color: 'var(--ghost)',
    marks: state.events
      .filter((e) => s.positions[e.id] !== undefined)
      .map((e) => ({ id: e.id, clock: e.clock, time: s.positions[e.id] ?? null })),
    links: s.pairs.map((p) => ({ id: p.id, aId: p.aId, bId: p.bId })),
  }))

  return { marks, links, calibs: calibView(state.groups, issueGroupIds), ghosts }
}

/** 固定快照的只读视图模型：位置取钉住时存档，不随当前校准变化。 */
export function buildSnapshotChart(snap: TimelineSnapshot, events: RawEvent[]): ChartModel {
  const byId = new Map(events.map((e) => [e.id, e]))
  const marks: ChartMark[] = events
    .filter((e) => snap.positions[e.id] !== undefined)
    .map((e) => {
      const t = snap.positions[e.id] ?? null
      const kind = snap.kinds[e.id] ?? 'none'
      return {
        id: e.id,
        clock: e.clock,
        time: t,
        kind,
        title: `[固定线] 钟 ${e.clock} · ${formatTime(e.reading, 1)}`,
        lines: [
          { k: '钟别', v: `练习钟 ${e.clock}` },
          { k: '原始读数', v: formatTime(e.reading, 1) },
          { k: '钉住时参考位置', v: t !== null ? formatTime(t, 1) : '无法换算' },
          { k: '当时换算方式', v: kindLabel(kind) },
        ],
      }
    })

  const links: ChartLink[] = snap.pairs.map((p) => {
    const pa = snap.positions[p.aId] ?? null
    const pb = snap.positions[p.bId] ?? null
    const gap = pa !== null && pb !== null ? pa - pb : null
    const withinTol = gap !== null && Math.abs(gap) <= snap.tolerance + 1e-9
    const a = byId.get(p.aId)
    const b = byId.get(p.bId)
    return {
      id: p.id,
      aId: p.aId,
      bId: p.bId,
      gap,
      withinTol,
      source: p.source,
      reviewed: p.reviewed,
      selected: false,
      title: `[固定线] ${p.source === 'manual' ? '人工配对' : '辅助配对'}`,
      lines: [
        { k: '配对方式', v: p.source === 'manual' ? '人工选择' : '容差辅助建议' },
        { k: '核对状态', v: p.reviewed ? '已核对' : '待核对' },
        {
          k: '钟 A / B 原读数',
          v: `${a ? formatTime(a.reading, 1) : '?'} / ${b ? formatTime(b.reading, 1) : '?'}`,
        },
        { k: '钉住时偏差', v: gap !== null ? formatDelta(gap) : '—' },
        { k: '当时容差', v: `±${snap.tolerance}s · ${withinTol ? '在容差内' : '超出容差'}` },
      ],
    }
  })

  const issueGroupIds = new Set<string>()
  for (const it of calibrationIssues(snap.groups)) it.groupIds.forEach((id) => issueGroupIds.add(id))

  return {
    marks,
    links,
    calibs: calibView(snap.groups, issueGroupIds),
    ghosts: [],
  }
}

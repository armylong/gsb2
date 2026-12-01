import { SAMPLE_EVENTS, SEGMENTS, SITES } from '../data/sample'
import {
  displayZoneId,
  eventsById,
  fingerprint,
  pairRows,
  resolutions,
  staleDecisions,
  stats,
  state,
} from '../store'
import { formatIsoUtc, formatOffset, formatWall } from './time'
import type { PairRowView } from './reconcile'

function timestampSuffix(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

function triggerDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

function serializeSide(eventId: string, key: string, utcMs: number): Record<string, unknown> {
  const e = eventsById.get(eventId)
  const resolved = resolutions.value.get(eventId)
  const cand = resolved?.candidates.find((c) => c.key === key)
  const hasCorrection = state.decisions[eventId]?.type === 'correct'
  return {
    eventId,
    station: e ? SITES[e.siteId].stationName : null,
    siteId: e?.siteId ?? null,
    rawRecord: e?.raw ?? null,
    observation: e?.observation ?? null,
    candidateKey: key,
    candidateUtc: formatIsoUtc(utcMs),
    candidateWallInSiteZone: cand ? formatWall(cand.wall) : hasCorrection ? '(人工补正时刻)' : null,
    zoneAbbr: cand?.zoneAbbr ?? null,
    candidateKind: cand?.kind ?? (key.endsWith('#correction') ? 'correction' : null),
  }
}

function serializePairRow(row: PairRowView): Record<string, unknown> {
  return {
    pairId: row.pairId,
    segmentId: row.segmentId,
    status: row.status,
    confirmed: row.status === 'confirmed',
    stale: row.stale,
    staleReasons: row.staleReasons,
    distanceMinutes: row.distanceMin,
    toleranceMinutes: state.settings.toleranceMin,
    multiMatch: row.multi,
    sideA: serializeSide(row.aEventId, row.aKey, row.aUtcMs),
    sideB: serializeSide(row.bEventId, row.bKey, row.bUtcMs),
    confirmation: row.state
      ? {
          status: row.state.status,
          decidedAt: row.state.decidedAt ?? null,
          fingerprint: row.state.fingerprint,
        }
      : null,
  }
}

/** 组装完整核对报告：原始记录 + 解析候选 + 人工决定 + 配对结论 */
export function buildReport(): Record<string, unknown> {
  const eventReports = SAMPLE_EVENTS.map((e) => {
    const resolved = resolutions.value.get(e.id)
    const decision = state.decisions[e.id]
    const stale = staleDecisions.value.find((d) => d.eventId === e.id)
    return {
      id: e.id,
      siteId: e.siteId,
      station: SITES[e.siteId].stationName,
      logName: SITES[e.siteId].logName,
      lineNo: e.lineNo,
      segmentId: e.segmentId,
      rawRecord: e.raw,
      rawNotation: e.notation,
      observation: e.observation,
      interpretation: resolved
        ? {
            zone: resolved.zone,
            status: resolved.status,
            summary: resolved.summary,
            candidates: resolved.candidates.map((c) => ({
              candidateKey: c.key,
              kind: c.kind,
              label: c.label,
              utc: formatIsoUtc(c.utcMs),
              epochMs: c.utcMs,
              siteZoneWall: formatWall(c.wall),
              zoneAbbr: c.zoneAbbr,
              offset: formatOffset(c.offsetMin),
            })),
          }
        : null,
      manualDecision: decision
        ? {
            type: decision.type,
            chosenCandidateKey: decision.chosenCandidateKey ?? null,
            correctionUtc:
              decision.correctionUtcMs != null ? formatIsoUtc(decision.correctionUtcMs) : null,
            correctionNote: decision.correctionNote ?? null,
            decidedAt: decision.decidedAt,
            staleReasons: stale?.reasons ?? [],
          }
        : null,
    }
  })

  return {
    meta: {
      title: '双站观测日志换钟时刻核对报告',
      generatedAt: new Date().toISOString(),
      sample: 'fixed-fake-logs-v1',
      disclaimer: '样例日志为虚构数据；rawRecord 字段为原始记录写法，未做任何改写。',
    },
    settings: {
      zoneAInterpretation: state.settings.zoneA,
      zoneBInterpretation: state.settings.zoneB,
      toleranceMin: state.settings.toleranceMin,
      displayZoneSelection: state.settings.displayZone,
      displayZoneResolved: displayZoneId.value,
      zoneFingerprint: fingerprint.value,
    },
    sites: Object.values(SITES).map((s) => ({
      id: s.id,
      station: s.stationName,
      log: s.logName,
      clockZone: s.defaultZone,
    })),
    segments: SEGMENTS,
    events: eventReports,
    pairings: pairRows.value.map(serializePairRow),
    summary: stats.value,
  }
}

export function exportJsonReport(): void {
  triggerDownload(
    `换钟核对报告-${timestampSuffix()}.json`,
    JSON.stringify(buildReport(), null, 2),
    'application/json;charset=utf-8',
  )
}

function csvCell(value: unknown): string {
  const s = value == null ? '' : typeof value === 'string' ? value : String(value)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** 导出配对核对表 CSV（含两侧原始记录、候选时刻、人工状态与失效原因） */
export function exportPairCsv(): void {
  const headers = [
    '段',
    '配对ID',
    '状态',
    '失效',
    '失效原因',
    '相隔分钟',
    '容差分钟',
    '一对多',
    '甲事件ID',
    '甲原始记录',
    '甲候选UTC',
    '甲候选钟面',
    '乙事件ID',
    '乙原始记录',
    '乙候选UTC',
    '乙候选钟面',
    '操作时间',
  ]
  const statusText: Record<string, string> = {
    suggested: '待确认',
    confirmed: '已确认',
    rejected: '已拒绝',
  }
  const lines = [headers.map(csvCell).join(',')]
  for (const row of pairRows.value) {
    const a = serializeSide(row.aEventId, row.aKey, row.aUtcMs)
    const b = serializeSide(row.bEventId, row.bKey, row.bUtcMs)
    lines.push(
      [
        row.segmentId,
        row.pairId,
        statusText[row.status] ?? row.status,
        row.stale ? '是' : '否',
        row.staleReasons.join('；'),
        row.distanceMin,
        state.settings.toleranceMin,
        row.multi ? '是' : '否',
        a.eventId,
        a.rawRecord,
        a.candidateUtc,
        a.candidateWallInSiteZone,
        b.eventId,
        b.rawRecord,
        b.candidateUtc,
        b.candidateWallInSiteZone,
        row.state?.decidedAt ?? '',
      ]
        .map(csvCell)
        .join(','),
    )
  }
  // BOM 便于 Excel 正确识别中文
  triggerDownload(
    `换钟配对核对-${timestampSuffix()}.csv`,
    `﻿${lines.join('\r\n')}`,
    'text/csv;charset=utf-8',
  )
}

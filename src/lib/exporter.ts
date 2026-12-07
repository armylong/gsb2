// 导出：经核对的配对时间 + 双方原读数；未能确认成对的信号也以换算位置入清单。

import type { AppState, PairLink, RawEvent } from './types'
import type { ConversionBundle } from './calibration'
import { kindLabel } from './calibration'
import type { PairGap } from './pairing'
import { downloadText } from './util'
import { fileStamp, formatTime } from './time'

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v)
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function toCsv(headers: string[], rows: (string | number | null | undefined)[][]): string {
  const lines = [headers.map(csvCell).join(',')]
  for (const row of rows) lines.push(row.map(csvCell).join(','))
  return '﻿' + lines.join('\r\n')
}

function pairInfo(
  ev: RawEvent,
  state: AppState,
  gaps: Map<string, PairGap>,
): { pair?: PairLink; gap?: PairGap; verified: number | null } {
  const pair = state.pairs.find((p) => p.aId === ev.id || p.bId === ev.id)
  if (!pair) return { verified: null }
  const gap = gaps.get(pair.id)
  let verified: number | null = null
  if (pair.reviewed && gap && gap.pa !== null && gap.pb !== null) {
    verified = (gap.pa + gap.pb) / 2
  }
  return { pair, gap, verified }
}

/** 事件级扁平清单 CSV：每条原始信号一行。 */
export function buildEventsCsv(state: AppState, bundle: ConversionBundle, gaps: Map<string, PairGap>): string {
  const headers = [
    '信号ID', '钟别', '原始读数(时分秒)', '原始读数(秒)',
    '换算参考时刻', '换算类型', '换算斜率',
    '配对ID', '配对方式', '核对状态', '配对另一侧信号', '另一侧原始读数', '另一侧换算时刻',
    '两侧偏差(秒)', '是否在容差内', '核对后事件时间', '校准版本', '样例标记', '备注',
  ]
  const events = [...state.events].sort((x, y) =>
    x.clock === y.clock ? x.reading - y.reading || x.seq - y.seq : x.clock < y.clock ? -1 : 1,
  )
  const rows = events.map((ev) => {
    const conv = bundle.byEvent.get(ev.id)
    const info = pairInfo(ev, state, gaps)
    const otherId = info.pair ? (info.pair.aId === ev.id ? info.pair.bId : info.pair.aId) : ''
    const other = otherId ? state.events.find((e) => e.id === otherId) : undefined
    const otherConv = other ? bundle.byEvent.get(other.id) : undefined
    const verifiedText = info.verified !== null ? formatTime(info.verified, 1) : ''
    return [
      ev.id,
      `钟${ev.clock}`,
      formatTime(ev.reading, 1),
      ev.reading.toFixed(1),
      conv?.ref !== null && conv?.ref !== undefined ? formatTime(conv.ref, 1) : '',
      conv ? kindLabel(conv.kind) : '',
      conv?.slope !== undefined ? conv.slope.toFixed(5) : '',
      info.pair?.id ?? '',
      info.pair ? (info.pair.source === 'manual' ? '人工' : '容差自动') : '',
      info.pair
        ? info.pair.reviewed
          ? '已核对'
          : '待核对'
        : '未配对',
      otherId,
      other ? formatTime(other.reading, 1) : '',
      otherConv?.ref !== null && otherConv?.ref !== undefined ? formatTime(otherConv.ref, 1) : '',
      info.gap && info.gap.gap !== null ? info.gap.gap.toFixed(2) : '',
      info.gap ? (info.gap.withinTol ? '是' : '否') : '',
      verifiedText,
      `v${state.versions.find((v) => v.id === state.activeVersionId)?.seq ?? ''}`,
      ev.sampleTag ? ev.sampleTag : '',
      ev.note ?? '',
    ]
  })
  return toCsv(headers, rows)
}

export function exportEventsCsv(state: AppState, bundle: ConversionBundle, gaps: Map<string, PairGap>): void {
  downloadText(`双钟时间线_事件清单_${fileStamp()}.csv`, buildEventsCsv(state, bundle, gaps), 'text/csv;charset=utf-8')
}

/** 配对级清单 CSV：每条（含待核对）配对一行，突出经核对的事件时间。 */
export function buildPairsCsv(state: AppState, bundle: ConversionBundle, gaps: Map<string, PairGap>): string {
  const headers = [
    '配对ID', '配对方式', '核对状态', '是否在当前容差内', '偏差(秒)',
    '钟A信号ID', '钟A原始读数', '钟A换算参考时刻',
    '钟B信号ID', '钟B原始读数', '钟B换算参考时刻',
    '核对后事件时间(两侧均值)', '容差设置(秒)', '校准版本', '创建时间',
  ]
  const byId = new Map(state.events.map((e) => [e.id, e]))
  const rows = state.pairs.map((p) => {
    const g = gaps.get(p.id)
    const a = byId.get(p.aId)
    const b = byId.get(p.bId)
    const ca = bundle.byEvent.get(p.aId)
    const cb = bundle.byEvent.get(p.bId)
    const verified = p.reviewed && g && g.pa !== null && g.pb !== null ? (g.pa + g.pb) / 2 : null
    return [
      p.id,
      p.source === 'manual' ? '人工选择' : '容差辅助',
      p.reviewed ? '已核对' : '待核对',
      g ? (g.withinTol ? '是' : '否（超容差）') : '',
      g && g.gap !== null ? g.gap.toFixed(2) : '',
      p.aId,
      a ? formatTime(a.reading, 1) : '',
      ca?.ref !== null && ca?.ref !== undefined ? formatTime(ca.ref, 1) : '',
      p.bId,
      b ? formatTime(b.reading, 1) : '',
      cb?.ref !== null && cb?.ref !== undefined ? formatTime(cb.ref, 1) : '',
      verified !== null ? formatTime(verified, 2) : '',
      state.tolerance,
      `v${state.versions.find((v) => v.id === state.activeVersionId)?.seq ?? ''}`,
      new Date(p.createdAt).toLocaleString('zh-CN'),
    ]
  })
  return toCsv(headers, rows)
}

export function exportPairsCsv(state: AppState, bundle: ConversionBundle, gaps: Map<string, PairGap>): void {
  downloadText(`双钟时间线_配对清单_${fileStamp()}.csv`, buildPairsCsv(state, bundle, gaps), 'text/csv;charset=utf-8')
}

/** 全量 JSON 字符串：校准版本历史、事件、配对、固定快照，便于归档/再导入。 */
export function buildWorkbookJson(state: AppState, bundle: ConversionBundle): string {
  const payload = {
    tool: 'dual-clock-timeline',
    exportedAt: new Date().toISOString(),
    domain: state.domain,
    toleranceSec: state.tolerance,
    sampleConfig: state.config,
    activeVersionId: state.activeVersionId,
    calibrationVersions: state.versions,
    currentGroups: state.groups,
    events: state.events,
    pairs: state.pairs,
    snapshots: state.snapshots,
    converted: Object.fromEntries(
      Object.entries(bundle.converted).map(([id, c]) => [
        id,
        { ref: c.ref, kind: c.kind, slope: c.slope ?? null },
      ]),
    ),
  }
  return JSON.stringify(payload, null, 2)
}

export function exportJson(state: AppState, bundle: ConversionBundle): void {
  downloadText(`双钟时间线_全量数据_${fileStamp()}.json`, buildWorkbookJson(state, bundle), 'application/json;charset=utf-8')
}

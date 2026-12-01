/**
 * CSV 导出：
 *  - 复核清单：每个泳道每个节点一行，带采用的原始号/补登号，方便对账
 *  - 原始对账明细：每条原始信号/补登一行，带当前有效泳道与处置状态
 * 带 UTF-8 BOM，Excel 直接打开中文不乱码。
 */
import type { RaceDef, RawSignal, ReviewData } from '../types'
import { buildSignalViews, resolveLane, fmtTime } from './timing'

export interface ExportSession {
  race: RaceDef
  rawSignals: RawSignal[]
  data: ReviewData
}

function csvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value)
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  const lines = [header.map(csvCell).join(',')]
  for (const row of rows) lines.push(row.map(csvCell).join(','))
  return '﻿' + lines.join('\r\n')
}

export function downloadCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

function statusOf(session: ExportSession, lane: number, signature: string): string {
  const conf = session.data.confirmed[lane]
  if (conf && conf.signature === signature) return '已确认有效'
  if (conf) return '结果变更·待复核'
  return '待复核'
}

/** 复核后的清单（含每个节点采用的信号原始号） */
export function buildReviewCsv(sessions: ExportSession[]): string {
  const header = [
    '场次', '场景', '泳道', '节点', '节点顺序', '比赛时间(秒)', '比赛时间',
    '分段用时(秒)', '采用信号号', '信号来源', '原始上报泳道', '接收序号', '上报设备/来源',
    '复核状态', '备注/原因',
  ]
  const rows: (string | number | null | undefined)[][] = []
  for (const session of sessions) {
    const { race, rawSignals, data } = session
    const views = buildSignalViews(race, rawSignals, data)
    for (let lane = 1; lane <= race.laneCount; lane++) {
      const res = resolveLane(race, lane, views, data)
      const status = statusOf(session, lane, res.signature)
      for (const slot of res.slots) {
        const v = slot.signal
        let origin = ''
        let rawLane: string | number = ''
        let seq: string | number = ''
        let device = ''
        let note = ''
        if (v?.origin === 'raw' && v.raw) {
          origin = '原始触板信号'
          rawLane = v.raw.rawLane
          seq = v.raw.seq
          device = v.raw.device
          note = v.raw.note ?? ''
          if (data.laneOverrides[v.id] !== undefined && data.laneOverrides[v.id] !== v.raw.rawLane) {
            note = `已改派：${v.raw.rawLane}道→${lane}道；${note}`.replace(/；$/, '')
          }
        } else if (v?.origin === 'manual' && v.supplement) {
          origin = `人工补登（来源：${v.supplement.source}）`
          device = v.supplement.source
          note = `补登原因：${v.supplement.reason}；登记人：${v.supplement.operator}`
        }
        rows.push([
          race.name,
          race.scenarioTitle,
          lane,
          slot.checkpoint.label,
          slot.checkpoint.order,
          v ? v.t.toFixed(3) : '',
          v ? fmtTime(v.t) : '缺失',
          slot.splitSec !== null ? slot.splitSec.toFixed(3) : '',
          slot.adoptedId ?? '（缺失）',
          origin,
          rawLane,
          seq,
          device,
          status,
          note,
        ])
      }
    }
  }
  return toCsv(header, rows)
}

/** 原始信号对账明细：每条原始记录 + 每条补登的去向与处置 */
export function buildReconcileCsv(sessions: ExportSession[]): string {
  const header = [
    '场次', '记录号', '类型', '接收序号', '硬件原报泳道', '当前有效泳道', '比赛时间(秒)',
    '比赛时间', '设备/来源', '触板位置', '对位节点', '处置状态', '关联采用号', '备注/原因',
  ]
  const rows: (string | number | null | undefined)[][] = []
  for (const session of sessions) {
    const { race, rawSignals, data } = session
    const views = buildSignalViews(race, rawSignals, data)
    const resolutions = new Map<number, ReturnType<typeof resolveLane>>()
    for (let lane = 1; lane <= race.laneCount; lane++) resolutions.set(lane, resolveLane(race, lane, views, data))

    const dispositionOf = (id: string, effectiveLane: number): { node: string; disposition: string; adoptedBy: string } => {
      const res = resolutions.get(effectiveLane)
      if (!res) return { node: '', disposition: '泳道不存在', adoptedBy: '' }
      const adoptedSlot = res.slots.find((s) => s.adoptedId === id)
      if (adoptedSlot) return { node: adoptedSlot.checkpoint.label, disposition: '已采用', adoptedBy: id }
      const clusterSlot = res.slots.find((s) => s.cluster?.signals.some((x) => x.id === id))
      if (clusterSlot) return { node: clusterSlot.checkpoint.label, disposition: '同簇候选·未采用', adoptedBy: clusterSlot.adoptedId ?? '' }
      return { node: '', disposition: data.excluded[id] ? '已人工弃用' : '未对位/多余信号', adoptedBy: '' }
    }

    for (const r of [...rawSignals].sort((a, b) => a.seq - b.seq)) {
      const effective = data.laneOverrides[r.id] ?? r.rawLane
      const d = dispositionOf(r.id, effective)
      const excluded = data.excluded[r.id]
      let disposition = d.disposition
      if (excluded) disposition = `已人工弃用（${excluded.reason}）`
      const reassigned = data.laneOverrides[r.id] !== undefined && data.laneOverrides[r.id] !== r.rawLane
      const noteParts = [r.note ?? '', reassigned ? `跨泳道改派：原报 ${r.rawLane} 道 → 现属 ${effective} 道` : '']
        .filter(Boolean)
        .join('；')
      rows.push([
        race.name, r.id, '原始信号', r.seq, r.rawLane, effective, r.t.toFixed(3), fmtTime(r.t),
        r.device, r.wall, d.node, disposition, d.adoptedBy, noteParts,
      ])
    }

    for (const s of data.supplements) {
      const res = resolutions.get(s.lane)
      const adopted = res?.slots.find((x) => x.adoptedId === s.id)
      rows.push([
        race.name, s.id, '人工补登', '', '', s.lane, s.t.toFixed(3), fmtTime(s.t),
        `补登来源：${s.source}`, race.checkpoints.find((c) => c.id === s.checkpointId)?.label ?? s.checkpointId,
        adopted ? adopted.checkpoint.label : '',
        adopted ? '补登已采用' : '补登未采用（候选）',
        adopted ? s.id : '',
        `补登原因：${s.reason}；登记人：${s.operator}；时间：${s.createdAt}`,
      ])
    }
  }
  return toCsv(header, rows)
}

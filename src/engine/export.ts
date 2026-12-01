import type { Scenario } from '../types'
import type { EngineResult } from '../types'
import { reconcile, clauseExportText } from './reconcile'
import { DAILY_CAP, MAX_ORDINARY_INTERVENING, TRANSFER_REDUCTION, TRANSFER_WINDOW_SEC } from '../data/lines'
import { money } from './time'

function csvCell(v: string | number): string {
  const s = String(v)
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function download(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

function stamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

/** 构建对账 CSV 文本（不含 BOM；BOM 仅在下载时添加）。每笔收费一行，含金额拆分与全部条款判定。 */
export function buildCsv(scenario: Scenario, result: EngineResult, bills: Scenario['bills']): string {
  const recon = reconcile(result, bills)
  const header = [
    '归账日',
    '卡号',
    '行程ID',
    '收费ID',
    '线路',
    '计价方式',
    '乘车区段',
    '上车站',
    '下车站',
    '上车时间',
    '下车时间',
    '乘车时长(秒)',
    '基础票价',
    '换乘减免',
    '封顶调减',
    '应收金额',
    '用到的优惠/封顶条款与判定',
    '关联上车记录',
    '关联下车记录',
    '账单笔数',
    '账单金额合计',
    '对账状态',
    '账单-应收差额',
    '备注'
  ]
  const statusLabel: Record<string, string> = {
    match: '账实一致',
    overcharge: '账单多收',
    undercharge: '账单少收',
    duplicate: '重复扣费',
    'missing-bill': '无账单',
    'pending-ref': '引用待处理'
  }

  const lines: string[] = [header.map(csvCell).join(',')]
  for (const row of recon.rows) {
    const r = row.ride
    const fareMode = r.lineId === 'L101' ? '分区计价' : '固定车费(一票制)'
    const noteParts: string[] = []
    if (row.duplicateRefs.length) noteParts.push(`重复引用原记录:${row.duplicateRefs.join('/')}`)
    if (row.bills.length === 0) noteParts.push('模拟账单无对应流水')
    lines.push(
      [
        r.day,
        r.cardId,
        r.rideId,
        r.chargeId,
        `${r.lineCode}路`,
        fareMode,
        r.segmentLabel,
        r.boardStopName + (r.boardZone ? `(${r.boardZone}区)` : ''),
        r.alightStopName + (r.alightZone ? `(${r.alightZone}区)` : ''),
        r.boardTime,
        r.alightTime,
        r.durationSec,
        money(r.baseFare),
        money(r.transferReduction),
        money(r.capAdjustment),
        money(r.finalAmount),
        clauseExportText(r),
        r.startRecordId,
        r.endRecordId,
        row.bills.length,
        money(row.billedTotal),
        statusLabel[row.status] ?? row.status,
        money(row.diff),
        noteParts.join('；')
      ]
        .map(csvCell)
        .join(',')
    )
  }

  // 待处理记录与未匹配账单附在同一 CSV 末尾（空一行后以分区标题开头）
  if (result.pending.length > 0) {
    lines.push('')
    lines.push(['待处理记录（未产生收费）'].map(csvCell).join(','))
    lines.push(['记录ID', '时间', '线路', '站点', '类型', '原因', '说明'].map(csvCell).join(','))
    for (const p of result.pending) {
      lines.push(
        [p.recordId, p.time, `${p.lineCode}路`, p.stopName, `${p.kind}/${p.phase}`, p.reason, p.message]
          .map(csvCell)
          .join(',')
      )
    }
  }
  if (recon.unmatchedBills.length > 0) {
    lines.push('')
    lines.push(['未能匹配的账单流水'].map(csvCell).join(','))
    lines.push(['账单ID', '流水号', '时间', '线路', '金额', '引用记录', '原因'].map(csvCell).join(','))
    for (const u of recon.unmatchedBills) {
      lines.push(
        [u.bill.id, u.bill.txnNo, u.bill.time, u.bill.lineId, money(u.bill.amount), u.bill.refRecordId ?? '', u.reason]
          .map(csvCell)
          .join(',')
      )
    }
  }

  return lines.join('\r\n')
}

/** 导出逐笔对账 CSV（加 UTF-8 BOM，Excel 打开中文不乱码）。 */
export function exportCsv(scenario: Scenario, result: EngineResult, bills: Scenario['bills']) {
  const BOM = String.fromCharCode(0xfeff)
  const csv = BOM + buildCsv(scenario, result, bills)
  download(`公交费对账_${scenario.id}_${stamp()}.csv`, csv, 'text/csv;charset=utf-8')
}

/** 导出完整工作区 JSON（记录、账单、引擎结果、对账），便于存档/二次核对。 */
export function exportJson(scenario: Scenario, result: EngineResult, bills: Scenario['bills']) {
  const recon = reconcile(result, bills)
  const payload = {
    exportedAt: new Date().toISOString(),
    tool: 'bus-fare-drill',
    scenario: { id: scenario.id, name: scenario.name },
    rules: {
      transferWindowSec: TRANSFER_WINDOW_SEC,
      transferReduction: TRANSFER_REDUCTION,
      maxOrdinaryIntervening: MAX_ORDINARY_INTERVENING,
      dailyCap: DAILY_CAP,
      boundaryInclusive: true
    },
    records: scenario.records,
    bills,
    engineResult: result,
    reconciliation: recon
  }
  download(`公交费演习_${scenario.id}_${stamp()}.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8')
}

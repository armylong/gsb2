import type { BillItem, ReconcileResult, ReconcileRow, RideCharge } from '../types'
import { round2 } from './engine'
import { money } from './time'

/** 把运营商账单逐笔匹配到引擎算出的已确认行程，并识别重复引用/待处理引用。 */
export function reconcile(result: { charges: RideCharge[]; pending: { recordId: string }[] }, bills: BillItem[]): ReconcileResult {
  const recordToRide = new Map<string, RideCharge>()
  for (const ride of result.charges) {
    recordToRide.set(ride.startRecordId, ride)
    recordToRide.set(ride.endRecordId, ride)
  }
  const pendingRecordIds = new Set(result.pending.map((p) => p.recordId))

  const refGroups = new Map<string, BillItem[]>()
  for (const b of bills) {
    if (b.refRecordId) {
      const arr = refGroups.get(b.refRecordId) ?? []
      arr.push(b)
      refGroups.set(b.refRecordId, arr)
    }
  }

  const billRide = new Map<string, RideCharge>()
  const unmatchedBills: ReconcileResult['unmatchedBills'] = []
  for (const b of bills) {
    const ride = b.refRecordId ? recordToRide.get(b.refRecordId) : undefined
    if (ride) {
      billRide.set(b.id, ride)
    } else {
      const reason =
        b.refRecordId && pendingRecordIds.has(b.refRecordId)
          ? `账单引用的原记录 ${b.refRecordId} 仍在「待处理」，配对完成前无法核对`
          : b.refRecordId
            ? `账单引用的原记录 ${b.refRecordId} 匹配不到任何已确认行程`
            : '账单没有引用任何原始记录'
      unmatchedBills.push({ bill: b, reason })
    }
  }

  const rows: ReconcileRow[] = result.charges.map((ride) => {
    const bs = bills.filter((b) => billRide.get(b.id)?.rideId === ride.rideId)
    const duplicateRefs = [...new Set(bs.map((b) => b.refRecordId).filter((ref): ref is string => !!ref && (refGroups.get(ref)?.length ?? 0) > 1))]
    const billedTotal = round2(bs.reduce((s, b) => s + b.amount, 0))
    const diff = round2(billedTotal - ride.finalAmount)
    let status: ReconcileRow['status']
    if (bs.length === 0) status = 'missing-bill'
    else if (duplicateRefs.length > 0) status = 'duplicate'
    else if (Math.abs(diff) < 0.005) status = 'match'
    else if (diff > 0) status = 'overcharge'
    else status = 'undercharge'
    return { ride, bills: bs, billedTotal, duplicateRefs, status, diff }
  })

  const duplicateRefGroups = [...refGroups.entries()]
    .filter(([, arr]) => arr.length > 1)
    .map(([refRecordId, arr]) => ({
      refRecordId,
      billIds: arr.map((b) => b.id),
      amounts: arr.map((b) => b.amount)
    }))

  const confirmedTotal = result.charges.reduce((s, c) => s + c.finalAmount, 0)
  const billedTotal = bills.reduce((s, b) => s + b.amount, 0)

  return {
    rows,
    unmatchedBills,
    duplicateRefGroups,
    confirmedTotal: round2(confirmedTotal),
    billedTotal: round2(billedTotal),
    billCount: bills.length,
    pendingCount: pendingRecordIds.size,
    discrepancy: round2(billedTotal - confirmedTotal)
  }
}

export const STATUS_META: Record<ReconcileRow['status'], { label: string; tone: string; advice: string }> = {
  match: { label: '账实一致', tone: 'ok', advice: '账单金额与规则重算结果一致。' },
  overcharge: { label: '账单多收', tone: 'bad', advice: '运营商扣款高于按条款重算的应收，可凭条款明细申诉。' },
  undercharge: { label: '账单少收', tone: 'warn', advice: '账单金额低于重算应收。' },
  duplicate: { label: '重复扣费', tone: 'bad', advice: '多笔账单引用同一条原始记录，同一原记录不能被扣两次；应只保留一笔。' },
  'missing-bill': { label: '无账单', tone: 'warn', advice: '该行程在模拟账单中没有对应扣款流水。' },
  'pending-ref': { label: '引用待处理', tone: 'warn', advice: '账单引用的记录尚未配对完成。' }
}

export function clauseExportText(ride: RideCharge): string {
  return ride.clauses
    .map((c) => {
      const tag = c.outcome === 'applied' ? '生效' : c.outcome === 'denied' ? '未满足' : '说明'
      const checks = c.checks.map((k) => `${k.label}:${k.detail}`).join('；')
      return `[${c.clauseId}·${tag}] ${c.title} —— ${c.summary} 判定明细：${checks}`
    })
    .join('\n')
}

export function reconciliationSummaryText(r: ReconcileResult): string {
  return `已确认应收小计 ¥${money(r.confirmedTotal)}；模拟账单流水合计 ¥${money(r.billedTotal)}（${r.billCount} 笔）；待处理记录 ${r.pendingCount} 条；重复引用组 ${r.duplicateRefGroups.length} 组。`
}

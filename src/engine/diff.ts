import type { ChargeDiff, EngineResult, FieldChange, ResultDiff, RideCharge } from '../types'
import { money } from './time'

function transferOutcome(ride: RideCharge): string {
  const t = ride.clauses.find((c) => c.clauseId === 'T-60')
  if (!t) return '—'
  if (t.outcome === 'applied') return `生效（减 ¥${money(ride.transferReduction)}）`
  return '未生效'
}

function amountFields(before: RideCharge | undefined, after: RideCharge | undefined): FieldChange[] {
  const changes: FieldChange[] = []
  const b = before
  const a = after
  if (b && a) {
    if (b.baseFare !== a.baseFare) {
      changes.push({ label: '基础票价', before: `¥${money(b.baseFare)}`, after: `¥${money(a.baseFare)}`, tone: a.baseFare > b.baseFare ? 'up' : 'down' })
    }
    if (b.transferReduction !== a.transferReduction || transferOutcome(b) !== transferOutcome(a)) {
      changes.push({
        label: '换乘优惠 T-60',
        before: transferOutcome(b),
        after: transferOutcome(a),
        tone: a.transferReduction > b.transferReduction ? 'down' : a.transferReduction < b.transferReduction ? 'up' : 'info'
      })
    }
    if (b.capAdjustment !== a.capAdjustment) {
      changes.push({
        label: '封顶调减',
        before: b.capAdjustment === 0 ? '无' : `¥${money(b.capAdjustment)}`,
        after: a.capAdjustment === 0 ? '无' : `¥${money(a.capAdjustment)}`,
        tone: a.capAdjustment < b.capAdjustment ? 'down' : 'up'
      })
    }
    if (b.finalAmount !== a.finalAmount) {
      changes.push({
        label: '应收金额',
        before: `¥${money(b.finalAmount)}`,
        after: `¥${money(a.finalAmount)}`,
        tone: a.finalAmount > b.finalAmount ? 'up' : 'down'
      })
    }
  } else if (a) {
    changes.push({ label: '基础票价', before: '—', after: `¥${money(a.baseFare)}`, tone: 'info' })
    changes.push({
      label: '换乘优惠',
      before: '—',
      after: a.transferReduction > 0 ? `减免 ¥${money(a.transferReduction)}` : '无',
      tone: 'info'
    })
    changes.push({
      label: '封顶调减',
      before: '—',
      after: a.capAdjustment === 0 ? '无' : `¥${money(a.capAdjustment)}`,
      tone: 'info'
    })
    changes.push({ label: '应收金额', before: '—', after: `¥${money(a.finalAmount)}`, tone: 'info' })
  }
  return changes
}

export function diffResults(before: EngineResult, after: EngineResult): ResultDiff {
  const beforeMap = new Map(before.charges.map((c) => [c.rideId, c]))
  const afterMap = new Map(after.charges.map((c) => [c.rideId, c]))
  const chargeDiffs: ChargeDiff[] = []

  for (const ride of after.charges) {
    const b = beforeMap.get(ride.rideId)
    if (!b) {
      chargeDiffs.push({
        rideId: ride.rideId,
        chargeId: ride.chargeId,
        kind: 'new',
        segmentLabel: ride.segmentLabel,
        lineCode: ride.lineCode,
        afterAmount: ride.finalAmount,
        changes: amountFields(undefined, ride)
      })
    } else {
      const changes = amountFields(b, ride)
      if (changes.length > 0) {
        chargeDiffs.push({
          rideId: ride.rideId,
          chargeId: ride.chargeId,
          kind: 'changed',
          segmentLabel: ride.segmentLabel,
          lineCode: ride.lineCode,
          beforeAmount: b.finalAmount,
          afterAmount: ride.finalAmount,
          changes
        })
      }
    }
  }
  for (const ride of before.charges) {
    if (!afterMap.has(ride.rideId)) {
      chargeDiffs.push({
        rideId: ride.rideId,
        chargeId: ride.chargeId,
        kind: 'removed',
        segmentLabel: ride.segmentLabel,
        lineCode: ride.lineCode,
        beforeAmount: ride.finalAmount,
        changes: amountFields(ride, undefined)
      })
    }
  }

  const beforePendingKeys = new Set(before.pending.map((p) => p.key))
  const afterPendingKeys = new Set(after.pending.map((p) => p.key))
  const newPending = after.pending.filter((p) => !beforePendingKeys.has(p.key))
  const resolvedPending = before.pending.filter((p) => !afterPendingKeys.has(p.key))

  const totalBefore = before.totalConfirmed
  const totalAfter = after.totalConfirmed

  return {
    chargeDiffs,
    newPending,
    resolvedPending,
    totalBefore,
    totalAfter,
    pendingCountBefore: before.pending.length,
    pendingCountAfter: after.pending.length,
    hasAnyChange:
      chargeDiffs.length > 0 || newPending.length > 0 || resolvedPending.length > 0
  }
}

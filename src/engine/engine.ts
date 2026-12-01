import type {
  ClauseTrace,
  ConditionCheck,
  EngineResult,
  PendingItem,
  RawRecord,
  RideCharge,
  DayBucket,
  IntegrityIssue,
  Phase
} from '../types'
import { DAILY_CAP, getLine, getStop, MAX_ORDINARY_INTERVENING, RULE_TEXT, TRANSFER_REDUCTION, TRANSFER_WINDOW_SEC } from '../data/lines'
import { dayOf, formatClock, formatElapsed, formatDuration, money, parseLocal } from './time'

export function phaseOf(r: RawRecord): Phase {
  if (r.kind === 'swipe') return r.phase
  return r.kind === 'board' ? 'in' : 'out'
}

/** 时间线排序：时间 -> 同时刻手动顺序(tieOrder 缺省用 seq) -> 录入顺序 -> id */
export function compareRecords(a: RawRecord, b: RawRecord): number {
  if (a.time !== b.time) return a.time < b.time ? -1 : 1
  const oa = a.tieOrder ?? a.seq
  const ob = b.tieOrder ?? b.seq
  if (oa !== ob) return oa - ob
  if (a.seq !== b.seq) return a.seq - b.seq
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

export interface BaseFare {
  amount: number
  basis: string
}

export function computeBaseFare(lineId: string, boardZone: number, alightZone: number): BaseFare {
  const line = getLine(lineId)
  if (line.fareMode === 'flat') {
    return {
      amount: line.flatFare ?? 0,
      basis: `一票制：${line.fullName} 每程固定 ¥${money(line.flatFare ?? 0)}，与乘坐站数/分区无关。`
    }
  }
  const diff = Math.abs(boardZone - alightZone)
  const table = line.zoneFareTable ?? {}
  const amount = table[diff] ?? table[Math.max(...Object.keys(table).map(Number))] ?? 0
  const tableText = Object.keys(table)
    .sort((x, y) => Number(x) - Number(y))
    .map((k) => `跨${k}区 ¥${money(table[Number(k)])}`)
    .join('；')
  return {
    amount,
    basis: `分区计价：上车站在 ${boardZone} 区、下车站在 ${alightZone} 区，跨越 ${diff} 个分区；票价表（同区 ¥${money(table[0] ?? 0)}；${tableText}）→ 基础票价 ¥${money(amount)}。`
  }
}

export function baseFareText(ride: RideCharge): string {
  return computeBaseFare(ride.lineId, ride.boardZone, ride.alightZone).basis
}

interface Draft {
  rideId: string
  start: RawRecord
  end: RawRecord
}

interface PairingOutput {
  drafts: Draft[]
  pending: PendingItem[]
  usage: EngineResult['recordUsage']
  duplicateUse: string[]
}

function stopLabel(lineId: string, stopId: string): string {
  try {
    return getStop(lineId, stopId).name
  } catch {
    return stopId
  }
}
function lineLabel(lineId: string): string {
  return getLine(lineId).code
}

/** 配对：按时间线的「上车端 -> 下车端」状态机，要求同线路；每条记录只消费一次。 */
function pairRecords(records: RawRecord[], cardId: string): PairingOutput {
  const sorted = records.filter((r) => r.cardId === cardId).slice().sort(compareRecords)
  const drafts: Draft[] = []
  const pending: PendingItem[] = []
  const usage: EngineResult['recordUsage'] = {}
  const recordToRide = new Map<string, string>()
  const duplicateUse: string[] = []

  const markUsed = (id: string, role: string, rideId?: string) => {
    if (rideId) {
      const prev = recordToRide.get(id)
      if (prev && prev !== rideId) duplicateUse.push(id)
      recordToRide.set(id, rideId)
    }
    usage[id] = { rideId, role }
  }

  let open: RawRecord | null = null

  const pendingOf = (
    rec: RawRecord,
    reason: PendingItem['reason'],
    message: string,
    relatedRecordId?: string
  ): PendingItem => ({
    key: `${rec.id}:${reason}`,
    recordId: rec.id,
    cardId: rec.cardId,
    time: rec.time,
    lineId: rec.lineId,
    lineCode: lineLabel(rec.lineId),
    stopId: rec.stopId,
    stopName: stopLabel(rec.lineId, rec.stopId),
    kind: rec.kind,
    phase: phaseOf(rec),
    reason,
    message,
    relatedRecordId
  })

  for (const rec of sorted) {
    const phase = phaseOf(rec)
    if (phase === 'in') {
      if (open) {
        // 上一个上车端一直没有等到同线路下车端
        pending.push(
          pendingOf(
            open,
            'missing-alight',
            `上车后没有匹配到同线路（${lineLabel(open.lineId)}）的下车记录（下一条记录是 ${formatClock(rec.time)} 的 ${lineLabel(rec.lineId)} 上车端）。该行程暂不收费，可补录下车。`,
            rec.id
          )
        )
        markUsed(open.id, '未闭合上车端')
        open = null
      }
      open = rec
      markUsed(rec.id, '上车端（待配对）')
    } else {
      if (!open) {
        pending.push(
          pendingOf(rec, 'unpaired-out', `这条下车/下车刷卡记录之前没有对应的同卡上车记录，暂时挂起待处理。`)
        )
        markUsed(rec.id, '无配对下车端')
      } else if (rec.lineId !== open.lineId) {
        pending.push(
          pendingOf(
            open,
            'line-mismatch',
            `上车在 ${lineLabel(open.lineId)}（${stopLabel(open.lineId, open.stopId)}），却出现 ${lineLabel(rec.lineId)} 的下车记录（${stopLabel(rec.lineId, rec.stopId)}），线路不一致，无法配成同一区段。`,
            rec.id
          )
        )
        pending.push(
          pendingOf(
            rec,
            'line-mismatch',
            `下车记录属于 ${lineLabel(rec.lineId)}，但当前未闭合的上车记录属于 ${lineLabel(open.lineId)}，两条记录不能配成同一乘车区段。`,
            open.id
          )
        )
        markUsed(open.id, '线路不一致的上车端')
        markUsed(rec.id, '线路不一致的下车端')
        open = null
      } else {
        const rideId = `RIDE-${open.id}`
        drafts.push({ rideId, start: open, end: rec })
        markUsed(open.id, '上车端', rideId)
        markUsed(rec.id, '下车端', rideId)
        open = null
      }
    }
  }
  if (open) {
    pending.push(
      pendingOf(
        open,
        'missing-alight',
        `这条上车记录之后没有任何同线路下车记录，行程未闭合，保留待处理；补录下车后即可计价。`
      )
    )
    markUsed(open.id, '未闭合上车端')
  }

  return { drafts, pending, usage, duplicateUse }
}

interface Priced {
  charge: RideCharge
  anchorAlightMs: number
}

function priceDrafts(drafts: Draft[], cardId: string): { charges: RideCharge[]; days: DayBucket[] } {
  const charges: RideCharge[] = []
  let anchor: Priced | null = null
  let ordinaryIdsSinceAnchor: string[] = []
  const dayAccrued = new Map<string, number>()
  const dayRideIds = new Map<string, string[]>()
  const capTriggeredDays = new Set<string>()

  for (const d of drafts) {
    const line = getLine(d.start.lineId)
    const boardStop = getStop(line.id, d.start.stopId)
    const alightStop = getStop(line.id, d.end.stopId)
    const boardMs = parseLocal(d.start.time)
    const alightMs = parseLocal(d.end.time)
    const durationSec = Math.max(0, Math.round((alightMs - boardMs) / 1000))
    const day = dayOf(d.start.time)
    const base = computeBaseFare(line.id, boardStop.zone, alightStop.zone)

    const clauses: ClauseTrace[] = []
    let transferReduction = 0
    let transferAnchorRideId: string | undefined

    if (line.participatesTransfer) {
      const checks: ConditionCheck[] = []
      if (!anchor) {
        checks.push({
          key: 'anchor',
          label: '存在上一优惠程的「实际下车」时间',
          passed: false,
          detail: '本程是当前时间线上第一个可确认的优惠线路行程，前面没有已确认的优惠程可作为计时锚点。'
        })
        clauses.push({
          clauseId: RULE_TEXT.transferClauseId,
          title: RULE_TEXT.transferTitle,
          outcome: 'denied',
          amountEffect: 0,
          summary: '换乘优惠不生效：没有上一优惠程的实际下车记录可起算。',
          checks
        })
      } else {
        transferAnchorRideId = anchor.charge.rideId
        const elapsedSec = Math.round((boardMs - anchor.anchorAlightMs) / 1000)
        const timePassed = elapsedSec >= 0 && elapsedSec <= TRANSFER_WINDOW_SEC
        const chainPassed = ordinaryIdsSinceAnchor.length <= MAX_ORDINARY_INTERVENING
        checks.push({
          key: 'anchor',
          label: `计时起点：锚点行程 ${anchor.charge.chargeId} 的实际下车`,
          passed: true,
          detail: `${anchor.charge.lineCode}路「${anchor.charge.segmentLabel}」实际下车时间 ${anchor.charge.alightTime}（${formatClock(anchor.charge.alightTime)}）。`
        })
        checks.push({
          key: 'chain',
          label: `中间普通线路程数 ≤ ${MAX_ORDINARY_INTERVENING}（303路不参与优惠）`,
          passed: chainPassed,
          detail:
            ordinaryIdsSinceAnchor.length === 0
              ? '锚点优惠程与本程之间没有插入普通线路程。'
              : `中间插入 ${ordinaryIdsSinceAnchor.length} 程普通线路（${ordinaryIdsSinceAnchor
                  .map((id) => charges.find((c) => c.rideId === id)?.chargeId ?? id)
                  .join('、')}），规则允许至多 ${MAX_ORDINARY_INTERVENING} 程；该普通程不打断优惠链。`
        })
        checks.push({
          key: 'window',
          label: `时限条件：本次上车 − 上次实际下车 ≤ ${formatElapsed(TRANSFER_WINDOW_SEC)}（含恰好整点）`,
          passed: timePassed,
          detail: `本次上车 ${d.start.time}（${formatClock(d.start.time)}）− 上次实际下车 ${anchor.charge.alightTime}（${formatClock(
            anchor.charge.alightTime
          )}）= ${formatElapsed(elapsedSec)}。`
        })
        const ok = timePassed && chainPassed
        if (ok) {
          transferReduction = Math.min(TRANSFER_REDUCTION, base.amount)
          clauses.push({
            clauseId: RULE_TEXT.transferClauseId,
            title: RULE_TEXT.transferTitle,
            outcome: 'applied',
            amountEffect: -transferReduction,
            summary: `条件全部满足（间隔 ${formatElapsed(elapsedSec)} ≤ ${formatElapsed(
              TRANSFER_WINDOW_SEC
            )}，中间普通程 ${ordinaryIdsSinceAnchor.length} ≤ 1），换乘减免 ¥${money(transferReduction)}。`,
            checks
          })
        } else {
          const reasons: string[] = []
          if (!timePassed) {
            reasons.push(
              elapsedSec < 0
                ? '上车时间早于锚点实际下车时间，时间顺序异常'
                : `间隔 ${formatElapsed(elapsedSec)} 比时限多 ${formatElapsed(elapsedSec - TRANSFER_WINDOW_SEC)}`
            )
          }
          if (!chainPassed) reasons.push(`中间普通线路达 ${ordinaryIdsSinceAnchor.length} 程，超过允许的 1 程`)
          clauses.push({
            clauseId: RULE_TEXT.transferClauseId,
            title: RULE_TEXT.transferTitle,
            outcome: 'denied',
            amountEffect: 0,
            summary: `换乘优惠不生效：${reasons.join('；')}。`,
            checks
          })
        }
      }
    } else {
      clauses.push({
        clauseId: 'N-POLICY',
        title: `普通线路 ${line.code}路不参与换乘优惠`,
        outcome: 'info',
        amountEffect: 0,
        summary: line.ruleNote,
        checks: [
          {
            key: 'np',
            label: '线路优惠属性',
            passed: null,
            detail:
              '本程不享受换乘减免；若它位于两个优惠程之间，只占用「至多 1 程普通线」的名额，且不作为 60 分钟计时锚点。'
          }
        ]
      })
    }

    const netAfterTransfer = round2(base.amount - transferReduction)
    const accruedBefore = dayAccrued.get(day) ?? 0
    const capRemaining = round2(DAILY_CAP - accruedBefore)

    let capAdjustment = 0
    let finalAmount: number
    let capClause: ClauseTrace

    if (netAfterTransfer <= capRemaining + 1e-9) {
      finalAmount = netAfterTransfer
      capClause = {
        clauseId: RULE_TEXT.capClauseId,
        title: RULE_TEXT.capTitle,
        outcome: 'info',
        amountEffect: 0,
        summary: `归账日 ${day} 此前已计 ¥${money(accruedBefore)}，本程优惠后 ¥${money(netAfterTransfer)}，未触及 ¥${money(
          DAILY_CAP
        )} 上限。`,
        checks: [
          {
            key: 'day',
            label: '归账日按上车时间确定',
            passed: true,
            detail:
              dayOf(d.end.time) === day
                ? `上车与下车同在 ${day}。`
                : `上车 ${d.start.time}（${day}）、下车 ${d.end.time}（${dayOf(d.end.time)}）；跨午夜仍在同一趟车上，整程按上车日 ${day} 归账。`
          },
          {
            key: 'acc',
            label: '当日累计 / 封顶',
            passed: null,
            detail: `本程后当日累计 ¥${money(round2(accruedBefore + finalAmount))} / 上限 ¥${money(DAILY_CAP)}。`
          }
        ]
      }
    } else {
      finalAmount = Math.max(0, capRemaining)
      capAdjustment = round2(finalAmount - netAfterTransfer)
      capTriggeredDays.add(day)
      capClause = {
        clauseId: RULE_TEXT.capClauseId,
        title: RULE_TEXT.capTitle,
        outcome: 'applied',
        amountEffect: capAdjustment,
        summary: `当日此前已计 ¥${money(accruedBefore)}，距上限仅剩 ¥${money(capRemaining)}；本程优惠后 ¥${money(
          netAfterTransfer
        )}，按规则只收差额 ¥${money(finalAmount)}（封顶调减 ${money(capAdjustment)}）。`,
        checks: [
          {
            key: 'day',
            label: '归账日按上车时间确定',
            passed: true,
            detail:
              dayOf(d.end.time) === day
                ? `本程归账日为 ${day}。`
                : `本程跨午夜（下车于 ${d.end.time}），仍按上车日 ${day} 归账并占用当日额度。`
          },
          {
            key: 'cap',
            label: '封顶差额计算',
            passed: true,
            detail: `应收 = min(优惠后 ¥${money(netAfterTransfer)}, 上限 − 已计 = ¥${money(
              capRemaining
            )}) = ¥${money(finalAmount)}。`
          }
        ]
      }
    }
    clauses.push(capClause)

    const ride: RideCharge = {
      rideId: d.rideId,
      chargeId: `CHG-${d.start.id}`,
      cardId,
      day,
      lineId: line.id,
      lineCode: line.code,
      lineName: line.name,
      lineAccent: line.accent,
      lineAccentSoft: line.accentSoft,
      boardStopId: boardStop.id,
      alightStopId: alightStop.id,
      boardStopName: boardStop.name,
      alightStopName: alightStop.name,
      boardZone: boardStop.zone,
      alightZone: alightStop.zone,
      zoneDiff: Math.abs(boardStop.zone - alightStop.zone),
      segmentLabel: `${boardStop.name} → ${alightStop.name}`,
      boardTime: d.start.time,
      alightTime: d.end.time,
      durationSec,
      startRecordId: d.start.id,
      endRecordId: d.end.id,
      baseFare: base.amount,
      transferReduction,
      capAdjustment,
      finalAmount: round2(finalAmount),
      clauses,
      transferAnchorRideId: transferAnchorRideId,
      interveningOrdinaryRideIds: [...ordinaryIdsSinceAnchor]
    }
    charges.push(ride)

    dayAccrued.set(day, round2(accruedBefore + finalAmount))
    const ids = dayRideIds.get(day) ?? []
    ids.push(ride.rideId)
    dayRideIds.set(day, ids)

    if (line.participatesTransfer) {
      anchor = { charge: ride, anchorAlightMs: alightMs }
      ordinaryIdsSinceAnchor = []
    } else {
      ordinaryIdsSinceAnchor.push(ride.rideId)
    }
  }

  const days: DayBucket[] = [...dayRideIds.entries()].map(([day, rideIds]) => ({
    day,
    cardId,
    cap: DAILY_CAP,
    rideIds,
    totalCharged: round2(dayAccrued.get(day) ?? 0),
    capTriggered: capTriggeredDays.has(day)
  }))
  days.sort((a, b) => (a.day < b.day ? -1 : 1))
  return { charges, days }
}

export function runEngine(records: RawRecord[], cardId: string): EngineResult {
  const cardRecords = records.filter((r) => r.cardId === cardId)
  const pairing = pairRecords(records, cardId)
  const { charges, days } = priceDrafts(pairing.drafts, cardId)

  const tieGroupsMap = new Map<string, RawRecord[]>()
  for (const r of cardRecords) {
    const arr = tieGroupsMap.get(r.time) ?? []
    arr.push(r)
    tieGroupsMap.set(r.time, arr)
  }
  const tieGroups = [...tieGroupsMap.entries()]
    .filter(([, arr]) => arr.length > 1)
    .map(([time, arr]) => ({ time, recordIds: arr.slice().sort(compareRecords).map((r) => r.id) }))
    .sort((a, b) => (a.time < b.time ? -1 : 1))

  const integrity: IntegrityIssue[] = []
  if (pairing.duplicateUse.length > 0) {
    integrity.push({
      level: 'error',
      message: `发现 ${pairing.duplicateUse.length} 条原始记录被多个行程引用：${[...new Set(pairing.duplicateUse)].join(
        '、'
      )}。同一条原记录不能被扣两次。`
    })
  }
  integrity.push({
    level: 'ok',
    message: `完整性校验：${cardRecords.length} 条记录按时间线配对出 ${charges.length} 个乘车区段；每条记录最多归属一个行程。`
  })
  if (pairing.pending.length > 0) {
    integrity.push({
      level: 'warn',
      message: `${pairing.pending.length} 条记录暂时配不上对，已保留为「待处理」且未产生收费；已确认行程仍有独立小计。`
    })
  }

  return {
    cardId,
    charges,
    pending: pairing.pending,
    days,
    totalConfirmed: round2(charges.reduce((s, c) => s + c.finalAmount, 0)),
    recordUsage: pairing.usage,
    integrity,
    tieGroups,
    recordCount: cardRecords.length
  }
}

/** 给 UI 用的时长文本 */
export function rideDurationText(ride: RideCharge): string {
  return formatDuration(ride.durationSec)
}

import { describe, expect, it } from 'vitest'
import { SCENARIO_BOUNDARY, SCENARIO_CAP, SCENARIO_DISPUTE } from '../src/data/scenarios'
import type { RawRecord } from '../src/types'
import { runEngine } from '../src/engine/engine'
import { diffResults } from '../src/engine/diff'
import { reconcile } from '../src/engine/reconcile'

function chargeByStart(records: RawRecord[], cardId: string) {
  const r = runEngine(records, cardId)
  return { result: r, map: new Map(r.charges.map((c) => [c.startRecordId, c])) }
}

describe('场景 A：换乘卡点（60 分钟含整点）', () => {
  const s = SCENARIO_BOUNDARY
  const { result, map } = chargeByStart(s.records, s.cardId)

  it('配出 5 个区段、0 待处理，总额受 ¥12 封顶约束为 12', () => {
    expect(result.charges).toHaveLength(5)
    expect(result.pending).toHaveLength(0)
    expect(result.totalConfirmed).toBe(12)
  })

  it('09:40 的 202 路：中间夹 1 程 303 普通线，换乘仍生效，¥6−¥1=¥5', () => {
    const c = map.get('R-A05')!
    expect(c.baseFare).toBe(6)
    expect(c.transferReduction).toBe(1)
    expect(c.finalAmount).toBe(5)
    const t = c.clauses.find((x) => x.clauseId === 'T-60')!
    expect(t.outcome).toBe('applied')
    const chain = t.checks.find((k) => k.key === 'chain')!
    expect(chain.passed).toBe(true)
    expect(chain.detail).toContain('1 程')
  })

  it('恰好 60分00秒：按 ≤ 条件生效，同区票 ¥2−¥1=¥1', () => {
    const c = map.get('R-A07')!
    expect(c.baseFare).toBe(2)
    expect(c.transferReduction).toBe(1)
    expect(c.finalAmount).toBe(1)
    const t = c.clauses.find((x) => x.clauseId === 'T-60')!
    expect(t.outcome).toBe('applied')
    const win = t.checks.find((k) => k.key === 'window')!
    expect(win.passed).toBe(true)
    expect(win.detail).toContain('60分00秒')
  })

  it('晚 1 秒（60分01秒）：时限条件不满足，无换乘优惠，同区票全额 ¥2', () => {
    const c = map.get('R-A09')!
    expect(c.transferReduction).toBe(0)
    expect(c.finalAmount).toBe(2)
    const t = c.clauses.find((x) => x.clauseId === 'T-60')!
    expect(t.outcome).toBe('denied')
    const win = t.checks.find((k) => k.key === 'window')!
    expect(win.passed).toBe(false)
    expect(win.detail).toContain('60分01秒')
    expect(t.summary).toContain('多 0分01秒')
  })

  it('模拟账单与重算结果逐笔一致', () => {
    const recon = reconcile(result, s.bills)
    expect(recon.unmatchedBills).toHaveLength(0)
    expect(recon.rows.every((r) => r.status === 'match')).toBe(true)
    expect(recon.confirmedTotal).toBe(12)
  })
})

describe('场景 B：日封顶差额 + 跨午夜归账', () => {
  const s = SCENARIO_CAP
  const { result, map } = chargeByStart(s.records, s.cardId)

  it('白天累计 ¥9：前三程分别为 3 / 5 / 1', () => {
    expect(map.get('R-CP01')!.finalAmount).toBe(3)
    expect(map.get('R-CP03')!.finalAmount).toBe(5)
    expect(map.get('R-CP05')!.finalAmount).toBe(1)
  })

  it('23:47→00:12 跨午夜程按上车日 2026-11-19 归账，封顶只收差额 ¥3（调减 −¥2）', () => {
    const c = map.get('R-CP07')!
    expect(c.day).toBe('2026-11-19')
    expect(c.alightTime.startsWith('2026-11-20')).toBe(true)
    expect(c.baseFare).toBe(5)
    expect(c.transferReduction).toBe(0) // 距上一优惠程约 15 小时
    expect(c.capAdjustment).toBe(-2)
    expect(c.finalAmount).toBe(3)
    const cap = c.clauses.find((x) => x.clauseId === 'C-DAY')!
    expect(cap.outcome).toBe('applied')
    const day1 = result.days.find((d) => d.day === '2026-11-19')!
    expect(day1.totalCharged).toBe(12)
    expect(day1.capTriggered).toBe(true)
  })

  it('次日 00:31 新行程归入 2026-11-20，封顶重置；距实际下车 19 分钟换乘生效收 ¥5', () => {
    const c = map.get('R-CP09')!
    expect(c.day).toBe('2026-11-20')
    expect(c.transferReduction).toBe(1)
    expect(c.finalAmount).toBe(5)
    const day2 = result.days.find((d) => d.day === '2026-11-20')!
    expect(day2.totalCharged).toBe(5)
    expect(day2.capTriggered).toBe(false)
  })

  it('账单逐笔匹配（含封顶差额那笔 ¥3）；跨两天全场景合计 12+5=17', () => {
    expect(result.totalConfirmed).toBe(17)
    const recon = reconcile(result, s.bills)
    expect(recon.rows.every((r) => r.status === 'match')).toBe(true)
    expect(recon.confirmedTotal).toBe(17)
    expect(recon.billedTotal).toBe(17)
  })
})

describe('场景 C：模拟争议行程', () => {
  const s = SCENARIO_DISPUTE
  const initial = runEngine(s.records, s.cardId)
  const map = new Map(initial.charges.map((c) => [c.startRecordId, c]))

  it('初始配出 6 程，R-D01 缺下车保留待处理，已确认小计 ¥12', () => {
    expect(initial.charges).toHaveLength(6)
    expect(initial.pending.some((p) => p.recordId === 'R-D01' && p.reason === 'missing-alight')).toBe(true)
    expect(initial.totalConfirmed).toBe(12)
  })

  it('R-D04→R-D05 换乘生效收 ¥5；R-D08 因 60分52秒不优惠收 ¥3；R-D12 被封顶到 ¥0', () => {
    expect(map.get('R-D04')!.finalAmount).toBe(5)
    const x4 = map.get('R-D08')!
    expect(x4.transferReduction).toBe(0)
    expect(x4.finalAmount).toBe(3)
    const win = x4.clauses.find((c) => c.clauseId === 'T-60')!.checks.find((k) => k.key === 'window')!
    expect(win.passed).toBe(false)
    expect(win.detail).toContain('60分52秒')
    const x6 = map.get('R-D12')!
    expect(x6.baseFare).toBe(5)
    expect(x6.finalAmount).toBe(0)
    expect(x6.capAdjustment).toBe(-5)
  })

  it('对账识别 R-D04 被 B-D07/B-D08 重复引用，X2 状态为 duplicate 且账单合计 ¥18', () => {
    const recon = reconcile(initial, s.bills)
    const row = recon.rows.find((r) => r.ride.startRecordId === 'R-D04')!
    expect(row.status).toBe('duplicate')
    expect(row.duplicateRefs).toEqual(['R-D04'])
    expect(row.billedTotal).toBe(18)
    expect(recon.duplicateRefGroups).toHaveLength(1)
    expect(recon.duplicateRefGroups[0].billIds.sort()).toEqual(['B-D07', 'B-D08'])
    const pendingBill = recon.unmatchedBills.find((u) => u.bill.id === 'B-D09')!
    expect(pendingBill.reason).toContain('待处理')
  })

  it('更正 R-D05 时间为 09:25:10：R-D08 3→2（换乘生效），R-D12 0→1（封顶连锁）', () => {
    const corrected = s.records.map((r) => (r.id === 'R-D05' ? { ...r, time: '2026-11-25T09:25:10' } : r))
    const after = runEngine(corrected, s.cardId)
    const diff = diffResults(initial, after)
    const d4 = diff.chargeDiffs.find((d) => d.rideId === 'RIDE-R-D08')!
    expect(d4.kind).toBe('changed')
    expect([d4.beforeAmount, d4.afterAmount]).toEqual([3, 2])
    const d6 = diff.chargeDiffs.find((d) => d.rideId === 'RIDE-R-D12')!
    expect([d6.beforeAmount, d6.afterAmount]).toEqual([0, 1])
    // 日封顶总额不变（钱在程间再分配）
    expect(after.totalConfirmed).toBe(12)
    const x4After = after.charges.find((c) => c.startRecordId === 'R-D08')!
    expect(x4After.transferReduction).toBe(1)
  })

  it('补录 R-D01 的 07:57 下车：新增 RIDE-R-D01 ¥3，R-D02 程因新锚点 2→1，B-D09 转为匹配', () => {
    const alight: RawRecord = {
      id: 'R-D14',
      cardId: s.cardId,
      time: '2026-11-25T07:57:00',
      lineId: 'L101',
      stopId: 'L101-S5',
      kind: 'alight',
      phase: 'out',
      seq: 14,
      source: 'manual'
    }
    const after = runEngine([...s.records, alight], s.cardId)
    expect(after.pending.some((p) => p.recordId === 'R-D01')).toBe(false)
    const x0 = after.charges.find((c) => c.startRecordId === 'R-D01')!
    expect(x0.finalAmount).toBe(3)
    const x1 = after.charges.find((c) => c.startRecordId === 'R-D02')!
    expect(x1.transferReduction).toBe(1)
    expect(x1.finalAmount).toBe(1)
    const diff = diffResults(initial, after)
    expect(diff.chargeDiffs.some((d) => d.kind === 'new' && d.rideId === 'RIDE-R-D01')).toBe(true)

    const recon = reconcile(after, s.bills)
    const row0 = recon.rows.find((r) => r.ride.startRecordId === 'R-D01')!
    expect(row0.bills.some((b) => b.id === 'B-D09')).toBe(true)
    expect(row0.status).toBe('match')
    expect(recon.unmatchedBills.some((u) => u.bill.id === 'B-D09')).toBe(false)
  })

  it('颠倒 11:42 同时刻 R-D11/R-D12 顺序后，两程解体为待处理（手动定序影响配对）', () => {
    const reordered = s.records.map((r) => {
      if (r.id === 'R-D12') return { ...r, tieOrder: 0 }
      if (r.id === 'R-D11') return { ...r, tieOrder: 1 }
      return r
    })
    const after = runEngine(reordered, s.cardId)
    expect(after.charges).toHaveLength(4)
    const pendingIds = after.pending.map((p) => p.recordId)
    expect(pendingIds).toContain('R-D10')
    expect(pendingIds).toContain('R-D11')
    expect(pendingIds).toContain('R-D12')
    expect(pendingIds).toContain('R-D13')
  })
})

describe('通用不变量与额外规则', () => {
  it('所有内置场景：每条记录最多属于一个行程，无重复使用错误', () => {
    for (const s of [SCENARIO_BOUNDARY, SCENARIO_CAP, SCENARIO_DISPUTE]) {
      const r = runEngine(s.records, s.cardId)
      expect(r.integrity.some((i) => i.level === 'error')).toBe(false)
      const used = new Map<string, string>()
      for (const c of r.charges) {
        for (const id of [c.startRecordId, c.endRecordId]) {
          expect(used.has(id)).toBe(false)
          used.set(id, c.rideId)
        }
      }
    }
  })

  it('两个普通线路程插在优惠链中间：超出「至多 1 程」，换乘不生效', () => {
    const card = 'QL-TWO-ORD'
    const recs: RawRecord[] = [
      { id: 'T1B', cardId: card, time: '2026-12-01T09:00:00', lineId: 'L101', stopId: 'L101-S3', kind: 'board', phase: 'in', seq: 1, source: 'vehicle' },
      { id: 'T1A', cardId: card, time: '2026-12-01T09:10:00', lineId: 'L101', stopId: 'L101-S5', kind: 'alight', phase: 'out', seq: 2, source: 'vehicle' },
      { id: 'O1B', cardId: card, time: '2026-12-01T09:15:00', lineId: 'L303', stopId: 'L303-S1', kind: 'board', phase: 'in', seq: 3, source: 'vehicle' },
      { id: 'O1A', cardId: card, time: '2026-12-01T09:20:00', lineId: 'L303', stopId: 'L303-S3', kind: 'alight', phase: 'out', seq: 4, source: 'vehicle' },
      { id: 'O2B', cardId: card, time: '2026-12-01T09:25:00', lineId: 'L303', stopId: 'L303-S1', kind: 'board', phase: 'in', seq: 5, source: 'vehicle' },
      { id: 'O2A', cardId: card, time: '2026-12-01T09:30:00', lineId: 'L303', stopId: 'L303-S3', kind: 'alight', phase: 'out', seq: 6, source: 'vehicle' },
      { id: 'T2B', cardId: card, time: '2026-12-01T09:35:00', lineId: 'L202', stopId: 'L202-S1', kind: 'board', phase: 'in', seq: 7, source: 'card' },
      { id: 'T2A', cardId: card, time: '2026-12-01T09:45:00', lineId: 'L202', stopId: 'L202-S2', kind: 'swipe', phase: 'out', seq: 8, source: 'card' }
    ]
    const r = runEngine(recs, card)
    const t2 = r.charges.find((c) => c.startRecordId === 'T2B')!
    expect(t2.transferReduction).toBe(0)
    expect(t2.finalAmount).toBe(6)
    const chain = t2.clauses.find((c) => c.clauseId === 'T-60')!.checks.find((k) => k.key === 'chain')!
    expect(chain.passed).toBe(false)
    expect(chain.detail).toContain('2 程')
  })

  it('只有上车没有下车：记录进待处理且不产生收费', () => {
    const card = 'QL-MISS'
    const recs: RawRecord[] = [
      { id: 'M1', cardId: card, time: '2026-12-01T08:00:00', lineId: 'L101', stopId: 'L101-S3', kind: 'board', phase: 'in', seq: 1, source: 'vehicle' }
    ]
    const r = runEngine(recs, card)
    expect(r.charges).toHaveLength(0)
    expect(r.pending).toHaveLength(1)
    expect(r.pending[0].reason).toBe('missing-alight')
    expect(r.totalConfirmed).toBe(0)
  })
})

import { describe, expect, it } from 'vitest'
import { SCENARIO_BOUNDARY, SCENARIO_CAP, SCENARIO_DISPUTE } from '../src/data/scenarios'
import { runEngine } from '../src/engine/engine'
import { buildCsv } from '../src/engine/export'

describe('CSV 对账导出', () => {
  it('争议场景：6 笔收费行 + 条款全文 + 重复引用备注 + 待处理/未匹配账单区', () => {
    const s = SCENARIO_DISPUTE
    const r = runEngine(s.records, s.cardId)
    const csv = buildCsv(s, r, s.bills)
    expect(csv).toContain('归账日,卡号,行程ID,收费ID')
    expect(csv).toContain('用到的优惠/封顶条款与判定')
    expect(csv).toContain('T-60')
    expect(csv).toContain('C-DAY')
    expect(csv).toContain('重复引用原记录:R-D04')
    expect(csv).toContain('待处理记录（未产生收费）')
    expect(csv).toContain('B-D09')
    expect(csv).toContain('R-D01')
    const chargeRows = csv.split('\r\n').filter((l) => l.startsWith('2026-11-25,'))
    expect(chargeRows).toHaveLength(6)
    // 每一行都带应收金额列
    expect(csv).toContain('12.00')
  })

  it('卡点场景：导出包含恰好 60 分 00 秒与 60 分 01 秒的判定文案', () => {
    const s = SCENARIO_BOUNDARY
    const r = runEngine(s.records, s.cardId)
    const csv = buildCsv(s, r, s.bills)
    expect(csv).toContain('60分00秒')
    expect(csv).toContain('60分01秒')
    expect(csv).toContain('[T-60·生效]')
    expect(csv).toContain('[T-60·未满足]')
  })

  it('封顶场景：导出包含跨午夜归账日与封顶差额算式', () => {
    const s = SCENARIO_CAP
    const r = runEngine(s.records, s.cardId)
    const csv = buildCsv(s, r, s.bills)
    expect(csv).toContain('2026-11-19')
    expect(csv).toContain('2026-11-20')
    expect(csv).toContain('只收差额 ¥3.00')
    expect(csv).toContain('¥12.00')
  })
})

import { describe, expect, it } from 'vitest'
import { RACES, RAW_SIGNALS } from '../data/meet'
import {
  analyzeReceiptOrder,
  buildSignalViews,
  diffResolutions,
  previewChoice,
  resolveLane,
  validateSupplement,
} from './timing'
import { buildReconcileCsv, buildReviewCsv } from './export'
import type { ReviewData } from '../types'

function emptyData(): ReviewData {
  return { laneOverrides: {}, pins: {}, excluded: {}, supplements: [], confirmed: {} }
}

function session(raceId: string, data: ReviewData = emptyData()) {
  const race = RACES.find((r) => r.id === raceId)!
  const raw = RAW_SIGNALS.filter((s) => s.raceId === raceId)
  const views = buildSignalViews(race, raw, data)
  return { race, raw, data, views }
}

describe('需求1：接收顺序保留 + 迟到信号按比赛时间归位', () => {
  it('原始面板数据始终按 seq 排序，迟到包 RAW-A-018 虽 seq=18 仍对位到 1 道折返', () => {
    const { race, raw, views } = session('R1')
    expect(raw.map((r) => r.seq)).toEqual([...raw.map((r) => r.seq)].sort((a, b) => a - b))
    const res = resolveLane(race, 1, views, emptyData())
    const turn = res.slots.find((s) => s.checkpoint.id === 'turn-1')!
    expect(turn.adoptedId).toBe('RAW-A-018')
    expect(turn.signal?.t).toBeCloseTo(28.36, 3)

    const receipt = analyzeReceiptOrder(raw)
    expect(receipt.get('RAW-A-018')?.late).toBe(true)
    expect(receipt.get('RAW-A-018')?.laneReceiptRank).toBe(3) // 1道最后收到
    expect(receipt.get('RAW-A-018')?.laneTimeRank).toBe(2) // 比赛时间排第二
  })
})

describe('需求2：疑似重复簇与候选选择级联预览', () => {
  it('2道折返 120ms 双信号被聚为疑似重复簇，默认采用较早的 RAW-A-008', () => {
    const { race, views } = session('R1')
    const res = resolveLane(race, 2, views, emptyData())
    const turn = res.slots.find((s) => s.checkpoint.id === 'turn-1')!
    expect(turn.status).toBe('duplicate')
    expect(turn.cluster?.signals.map((s) => s.id)).toEqual(['RAW-A-008', 'RAW-A-009'])
    expect(turn.adoptedId).toBe('RAW-A-008')
    expect(res.duplicateGroups).toHaveLength(1)
  })

  it('2道改选簇内另一条：仅本趟时间变化，下游终点不变', () => {
    const { race, views, data } = session('R1')
    const p = previewChoice(race, 2, views, data, 'turn-1', 'RAW-A-009')
    const turn = p.changes.find((c) => c.checkpointId === 'turn-1')!
    const finish = p.changes.find((c) => c.checkpointId === 'finish')!
    expect(turn.changed).toBe(true)
    expect(turn.afterId).toBe('RAW-A-009')
    expect(finish.changed).toBe(false)
    expect(p.downstreamChanged).toBe(false)
  })

  it('3道两个都可能成立的折返候选：选较晚 RAW-A-010 会把终点级联到 RAW-A-016', () => {
    const { race, views, data } = session('R1')
    const base = resolveLane(race, 3, views, data)
    expect(base.mapping['turn-1']).toBe('RAW-A-006')
    expect(base.mapping['finish']).toBe('RAW-A-012')

    const p = previewChoice(race, 3, views, data, 'turn-1', 'RAW-A-010')
    expect(p.downstreamChanged).toBe(true)
    const finish = p.changes.find((c) => c.checkpointId === 'finish')!
    expect(finish.beforeId).toBe('RAW-A-012')
    expect(finish.afterId).toBe('RAW-A-016')

    // 预览不落库：原解析不变
    expect(resolveLane(race, 3, views, data).mapping['finish']).toBe('RAW-A-012')
  })

  it('人工 pin 提交后解析结果与预览一致', () => {
    const { race, views, data } = session('R1')
    data.pins['3:turn-1'] = 'RAW-A-010'
    const res = resolveLane(race, 3, views, data)
    expect(res.mapping['turn-1']).toBe('RAW-A-010')
    expect(res.mapping['finish']).toBe('RAW-A-016')
  })
})

describe('需求3：补登与时间合法性拦截', () => {
  it('R2 1道初始缺终点；合法手记时间 58.760 可补登', () => {
    const { race, views, data } = session('R2')
    expect(resolveLane(race, 1, views, data).complete).toBe(false)
    expect(validateSupplement(race, 1, 58.76, 'finish', views, data).ok).toBe(true)

    data.supplements.push({
      id: 'ADD-R2-001', raceId: 'R2', lane: 1, t: 58.76, checkpointId: 'finish',
      reason: '手记', source: '计时员手记', createdAt: 'now', operator: 'test',
    })
    data.pins['1:finish'] = 'ADD-R2-001'
    const views2 = buildSignalViews(race, RAW_SIGNALS.filter((s) => s.raceId === 'R2'), data)
    const res = resolveLane(race, 1, views2, data)
    expect(res.complete).toBe(true)
    expect(res.mapping['finish']).toBe('ADD-R2-001')
    expect(res.finalTime).toBeCloseTo(58.76, 3)
  })

  it('补在出发前 / 与相邻折返时间倒置都被拦截并给出原因', () => {
    const { race, views, data } = session('R2')
    const beforeStart = validateSupplement(race, 1, -0.2, 'finish', views, data)
    expect(beforeStart.ok).toBe(false)
    expect(beforeStart.errors.join('')).toContain('早于出发')

    const inverted = validateSupplement(race, 1, 25, 'finish', views, data)
    expect(inverted.ok).toBe(false)
    expect(inverted.errors.join('')).toContain('时间倒置')

    // 同泳道正常段仍可复核
    const res = resolveLane(race, 1, views, data)
    expect(res.mapping['turn-1']).toBe('RAW-B-007')
    expect(res.slots.find((s) => s.checkpoint.id === 'turn-1')?.status).toBe('ok')
  })
})

describe('需求4：跨泳道改派与确认签名失效', () => {
  it('RAW-A-007 从4道改派到5道：两道分段都变化，签名改变；未涉及的1道签名不变', () => {
    const r1 = session('R1')
    const data2 = emptyData()
    data2.laneOverrides['RAW-A-007'] = 5
    const views2 = buildSignalViews(r1.race, r1.raw, data2)

    const l4Before = resolveLane(r1.race, 4, r1.views, r1.data)
    const l5Before = resolveLane(r1.race, 5, r1.views, r1.data)
    const l1Before = resolveLane(r1.race, 1, r1.views, r1.data)
    const l4After = resolveLane(r1.race, 4, views2, data2)
    const l5After = resolveLane(r1.race, 5, views2, data2)
    const l1After = resolveLane(r1.race, 1, views2, data2)

    expect(l4Before.mapping['turn-1']).toBe('RAW-A-007')
    expect(l4After.mapping['turn-1']).toBe('RAW-A-011')
    expect(l5Before.complete).toBe(false)
    expect(l5After.complete).toBe(true)
    expect(l5After.mapping['turn-1']).toBe('RAW-A-007')

    expect(l4Before.signature).not.toBe(l4After.signature)
    expect(l5Before.signature).not.toBe(l5After.signature)
    expect(l1Before.signature).toBe(l1After.signature)

    const d4 = diffResolutions(l4Before, l4After).filter((d) => d.changed)
    const d5 = diffResolutions(l5Before, l5After).filter((d) => d.changed)
    expect(d4.map((d) => d.checkpointId)).toEqual(['turn-1'])
    expect(d5.map((d) => d.checkpointId)).toEqual(['turn-1'])
  })
})

describe('导出：复核清单与原始对账包含原始号', () => {
  it('两份 CSV 都包含场次、节点、采用原始号与全部原始信号号', () => {
    const sessions = RACES.map((race) => ({
      race,
      rawSignals: RAW_SIGNALS.filter((s) => s.raceId === race.id),
      data: emptyData(),
    }))
    const review = buildReviewCsv(sessions)
    const reconcile = buildReconcileCsv(sessions)
    expect(review).toContain('采用信号号')
    expect(review).toContain('RAW-A-018')
    expect(review).toContain('RAW-B-007')
    expect(reconcile).toContain('RAW-A-001')
    expect(reconcile).toContain('RAW-B-011')
    expect(reconcile).toContain('硬件原报泳道')
  })
})

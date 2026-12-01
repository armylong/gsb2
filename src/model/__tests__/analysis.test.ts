import { describe, expect, it } from 'vitest'
import { analyzeTimetable } from '../analysis'
import { changeDwell, setTrack, shiftTrain } from '../edit'
import { practiceSets } from '../practiceData'
import type { TimetableData } from '../types'

function findTrain(data: TimetableData, code: string) {
  const idx = data.trains.findIndex((t) => t.code === code)
  return { train: data.trains[idx], idx }
}

function dwellAt(data: TimetableData, code: string, stationId: string) {
  const { train } = findTrain(data, code)
  const i = train.stops.findIndex((s) => s.stationId === stationId)
  return { stop: train.stops[i], index: i }
}

describe('练习数据初始状态', () => {
  it('练习一初始零冲突、零折返告警', () => {
    const r = analyzeTimetable(practiceSets.A)
    expect(r.conflicts).toEqual([])
    expect(r.turnWarnings).toEqual([])
  })

  it('练习二初始零冲突、零折返告警', () => {
    const r = analyzeTimetable(practiceSets.B)
    expect(r.conflicts).toEqual([])
    expect(r.turnWarnings).toEqual([])
  })
})

describe('区间冲突', () => {
  it('同向追踪间隔不足报 headway，且不与相向冲突混淆', () => {
    let d = structuredClone(practiceSets.B)
    const { index } = dwellAt(d, '7201', 's2')
    const r1 = changeDwell(d, findTrain(d, '7201').train.id, index, 35, 'cascade')
    expect(r1.ok).toBe(true)
    if (!r1.ok) return
    d = r1.data
    const a = analyzeTimetable(d)
    const hw = a.conflicts.filter((c) => c.kind === 'headway')
    expect(hw.length).toBeGreaterThan(0)
    expect(hw.some((c) => c.locationId === 's2|s3' || c.locationId === 's3|s4')).toBe(true)
    // 此时还没碰上 7204
    expect(a.conflicts.some((c) => c.kind === 'headon')).toBe(false)
  })

  it('继续拖晚后在区间相向碰面，报 headon 且给出重叠时段', () => {
    let d = structuredClone(practiceSets.B)
    const { index } = dwellAt(d, '7201', 's2')
    const r1 = changeDwell(d, findTrain(d, '7201').train.id, index, 65, 'cascade')
    expect(r1.ok).toBe(true)
    if (!r1.ok) return
    d = r1.data
    const a = analyzeTimetable(d)
    const headon = a.conflicts.find((c) => c.kind === 'headon')
    expect(headon).toBeDefined()
    expect(['s2|s3', 's3|s4']).toContain(headon!.locationId)
    expect([headon!.trainA, headon!.trainB].sort()).toEqual(
      [findTrain(d, '7201').train.id, findTrain(d, '7204').train.id].sort(),
    )
    expect(headon!.endMin).toBeGreaterThan(headon!.startMin)
  })

  it('练习一拖晚 6101 后与 6102 在单线区间碰头', () => {
    let d = structuredClone(practiceSets.A)
    const { index } = dwellAt(d, '6101', 's2')
    const r1 = changeDwell(d, findTrain(d, '6101').train.id, index, 25, 'cascade')
    expect(r1.ok).toBe(true)
    if (!r1.ok) return
    d = r1.data
    const a = analyzeTimetable(d)
    expect(a.conflicts.some((c) => c.kind === 'headon')).toBe(true)
  })

  it('整列平移压到追踪间隔也能检出 headway', () => {
    let d = structuredClone(practiceSets.A)
    const r1 = shiftTrain(d, findTrain(d, '6101').train.id, 58)
    expect(r1.ok).toBe(true)
    if (!r1.ok) return
    d = r1.data
    const a = analyzeTimetable(d)
    expect(a.conflicts.some((c) => c.kind === 'headway' && c.locationId === 's1|s2')).toBe(true)
  })
})

describe('站内冲突与副线', () => {
  it('杉岭垭口只有一个位置，两车重叠时报 station 冲突', () => {
    let d = structuredClone(practiceSets.B)
    const { index } = dwellAt(d, '7203', 's2')
    const r1 = changeDwell(d, findTrain(d, '7203').train.id, index, 25, 'cascade')
    expect(r1.ok).toBe(true)
    if (!r1.ok) return
    d = r1.data
    const a = analyzeTimetable(d)
    const st = a.conflicts.find((c) => c.kind === 'station' && c.locationId === 's3')
    expect(st).toBeDefined()
  })

  it('会让站主副线分开时不冲突；都排主线才冲突', () => {
    const d0 = structuredClone(practiceSets.A)
    // 6103 原本在鹤湾进副线、6104 走主线，初始无冲突
    expect(analyzeTimetable(d0).conflicts).toEqual([])
    const r = setTrack(d0, findTrain(d0, '6103').train.id, dwellAt(d0, '6103', 's4').index, 'main')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const a = analyzeTimetable(r.data)
    expect(a.conflicts.some((c) => c.kind === 'station' && c.locationId === 's4')).toBe(true)
  })
})

describe('线路选择校验', () => {
  it('没有副线的站不允许安排 siding', () => {
    const d = practiceSets.A
    const r = setTrack(d, findTrain(d, '6101').train.id, dwellAt(d, '6101', 's3').index, 'siding')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('没有副线')
  })

  it('通过不停车的站（到点=开点）不能安排副线', () => {
    const d = practiceSets.A
    // 6102 在鹤湾会让站通过不停车（该站虽有副线，但零停留无法安排进侧线）
    const r = setTrack(d, findTrain(d, '6102').train.id, dwellAt(d, '6102', 's4').index, 'siding')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('通过不停车')
  })

  it('停留不能改成负数', () => {
    const d = practiceSets.A
    const id = findTrain(d, '6101').train.id
    expect(changeDwell(d, id, 1, -1, 'station').ok).toBe(false)
    expect(changeDwell(d, id, 1, -1, 'cascade').ok).toBe(false)
  })
})

describe('折返', () => {
  it('练习一：拖晚 6105 后只提示后程 6106，不自动改点', () => {
    let d = structuredClone(practiceSets.A)
    const id = findTrain(d, '6105').train.id
    const r1 = changeDwell(d, id, 0, 5, 'cascade')
    expect(r1.ok).toBe(true)
    if (!r1.ok) return
    d = r1.data
    const a = analyzeTimetable(d)
    expect(a.turnWarnings).toHaveLength(1)
    const w = a.turnWarnings[0]
    expect(w.firstTrain).toBe(findTrain(d, '6105').train.id)
    expect(w.secondTrain).toBe(findTrain(d, '6106').train.id)
    expect(w.available).toBe(5)
    expect(w.shortBy).toBe(3)
    // 6106 时刻原封不动
    const t6106 = findTrain(d, '6106').train
    expect(t6106.stops[0].depart).toBe(11 * 60 + 5)
  })

  it('练习二：7205 拖晚 3 分钟即触发折返告警', () => {
    let d = structuredClone(practiceSets.B)
    const id = findTrain(d, '7205').train.id
    const r1 = changeDwell(d, id, 1, 5, 'cascade')
    expect(r1.ok).toBe(true)
    if (!r1.ok) return
    d = r1.data
    const a = analyzeTimetable(d)
    expect(a.turnWarnings.some((w) => w.secondTrain === findTrain(d, '7206').train.id)).toBe(true)
  })
})

describe('本站修改与级联修改', () => {
  it('station 范围只动本站出发，cascade 把后续点整体平移', () => {
    const d = practiceSets.A
    const id = findTrain(d, '6101').train.id
    const rStation = changeDwell(d, id, 1, 5, 'station')
    expect(rStation.ok).toBe(true)
    if (rStation.ok) {
      const t = findTrain(rStation.data, '6101').train
      expect(t.stops[1].depart - t.stops[1].arrive).toBe(5)
      expect(t.stops[2].arrive).toBe(8 * 60 + 35) // 杉岭到达不变
    }
    const rCascade = changeDwell(d, id, 1, 5, 'cascade')
    expect(rCascade.ok).toBe(true)
    if (rCascade.ok) {
      const t = findTrain(rCascade.data, '6101').train
      expect(t.stops[2].arrive).toBe(8 * 60 + 25) // 后续全部 -10
      expect(t.stops[4].arrive).toBe(8 * 60 + 48)
    }
  })
})

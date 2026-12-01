import { describe, expect, it } from 'vitest'
import {
  formatIsoUtc,
  getDayClockMap,
  getOffsetMinutes,
  wallToUtcCandidates,
  zonedParts,
} from './time'

const NY = 'America/New_York'
const SH = 'Asia/Shanghai'

describe('wallToUtcCandidates 换钟语义', () => {
  it('秋令回拨日的 01:30 得到两个相差 1 小时的候选', () => {
    const cands = wallToUtcCandidates({ year: 2024, month: 11, day: 3, hour: 1, minute: 30, second: 0 }, NY)
    expect(cands).toHaveLength(2)
    expect(formatIsoUtc(cands[0].utcMs)).toBe('2024-11-03T05:30:00Z')
    expect(cands[0].offsetMin).toBe(-240)
    expect(formatIsoUtc(cands[1].utcMs)).toBe('2024-11-03T06:30:00Z')
    expect(cands[1].offsetMin).toBe(-300)
    expect(zonedParts(cands[0].utcMs, NY).abbr).toBe('EDT')
    expect(zonedParts(cands[1].utcMs, NY).abbr).toBe('EST')
  })

  it('春令前拨日的 02:30 是不存在的钟点，返回空候选', () => {
    const cands = wallToUtcCandidates({ year: 2024, month: 3, day: 10, hour: 2, minute: 30, second: 0 }, NY)
    expect(cands).toHaveLength(0)
  })

  it('跳变后的 03:15 正常映射到 07:15Z（EDT）', () => {
    const cands = wallToUtcCandidates({ year: 2024, month: 3, day: 10, hour: 3, minute: 15, second: 0 }, NY)
    expect(cands).toHaveLength(1)
    expect(formatIsoUtc(cands[0].utcMs)).toBe('2024-03-10T07:15:00Z')
    expect(cands[0].offsetMin).toBe(-240)
  })

  it('跨午夜记录按真实日期正确定位（11-02 23:55 EDT → 11-03 03:55Z）', () => {
    const cands = wallToUtcCandidates({ year: 2024, month: 11, day: 2, hour: 23, minute: 55, second: 0 }, NY)
    expect(formatIsoUtc(cands[0].utcMs)).toBe('2024-11-03T03:55:00Z')
  })

  it('上海时区无夏令时，05:30Z 对应 13:30 (+480)', () => {
    const ms = Date.parse('2024-11-03T05:30:00Z')
    expect(getOffsetMinutes(ms, SH)).toBe(480)
    const p = zonedParts(ms, SH)
    expect(`${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`).toBe('2024-11-3 13:30')
  })
})

describe('getDayClockMap 区间识别', () => {
  it('2024-11-03 识别出 01:00–02:00 的重复区间，每分钟有两个落点', () => {
    const map = getDayClockMap(NY, 2024, 11, 3)
    expect(map.overlaps).toHaveLength(1)
    const ov = map.overlaps[0]
    expect(ov.wallStart.hour).toBe(1)
    expect(ov.wallEnd.hour).toBe(2)
    expect(map.minuteMap[1 * 60 + 30]).toHaveLength(2)
    expect(map.minuteMap[1 * 60 + 30].map((t) => formatIsoUtc(t)).sort()).toEqual([
      '2024-11-03T05:30:00Z',
      '2024-11-03T06:30:00Z',
    ])
  })

  it('2024-03-10 识别出 02:00–03:00 的跳过缺口，该小时分钟无映射', () => {
    const map = getDayClockMap(NY, 2024, 3, 10)
    expect(map.gaps).toHaveLength(1)
    const gap = map.gaps[0]
    expect(gap.wallStart.hour).toBe(2)
    expect(gap.wallEnd.hour).toBe(3)
    expect(map.minuteMap[2 * 60 + 30]).toEqual([])
    expect(map.minuteMap[3 * 60]).toHaveLength(1)
  })
})

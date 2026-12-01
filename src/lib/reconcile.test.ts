import { describe, expect, it } from 'vitest'
import { SAMPLE_EVENTS } from '../data/sample'
import { buildPairRows, buildSuggestions, resolveEvent, settingsFingerprint } from './reconcile'
import type { EventDecision, PairState } from '../types'

const ZONE_A = 'America/New_York'
const ZONE_B = 'Asia/Shanghai'

function resolveAll(zoneA = ZONE_A, zoneB = ZONE_B) {
  const map = new Map(SAMPLE_EVENTS.map((e) => [e.id, resolveEvent(e, e.siteId === 'A' ? zoneA : zoneB)]))
  return map
}

describe('固定样例解析', () => {
  it('A-N3 与 A-N5 两条相同 01:30 记录都解析为歧义双候选', () => {
    const map = resolveAll()
    for (const id of ['A-N3', 'A-N5']) {
      const r = map.get(id)!
      expect(r.status).toBe('ambiguous')
      expect(r.candidates.map((c) => c.utcMs).sort((a, b) => a - b)).toEqual([
        Date.parse('2024-11-03T05:30:00Z'),
        Date.parse('2024-11-03T06:30:00Z'),
      ])
    }
  })

  it('A-M4 的 02:30 判定为无效时间', () => {
    expect(resolveAll().get('A-M4')?.status).toBe('invalid')
  })

  it('带偏移/UTC 记录均为唯一候选', () => {
    for (const id of ['A-M3', 'A-M6', 'A-N4', 'B-M1', 'B-N6']) {
      expect(resolveAll().get(id)?.candidates).toHaveLength(1)
    }
  })
})

describe('按实际时刻配对（容差 10 分钟）', () => {
  const decisions: Record<string, EventDecision> = {}
  const suggestions = buildSuggestions(SAMPLE_EVENTS, resolveAll(), decisions, 10)

  function pairsOf(eventId: string) {
    return suggestions.filter((s) => s.aEventId === eventId || s.bEventId === eventId)
  }

  it('跨午夜与精确对端正确配对', () => {
    const a1 = pairsOf('A-N1')
    expect(a1).toHaveLength(1)
    expect(a1[0].bEventId).toBe('B-N1')
    expect(a1[0].distanceMin).toBe(0)
  })

  it('A-N3 的早候选配 B-N3(05:30Z)，晚候选配 B-N6(06:30Z)', () => {
    const aN3 = pairsOf('A-N3')
    const keys = aN3.map((s) => ({ aKey: s.aKey, b: s.bEventId, dist: s.distanceMin }))
    expect(keys).toContainEqual(expect.objectContaining({ aKey: 'A-N3#0', b: 'B-N3', dist: 0 }))
    expect(keys).toContainEqual(expect.objectContaining({ aKey: 'A-N3#1', b: 'B-N6', dist: 0 }))
  })

  it('A-N6(12:05Z) 同时配到 B-N8(12:04) 与 B-N9(12:14) 两条', () => {
    const p = pairsOf('A-N6')
    expect(p).toHaveLength(2)
    expect(p.map((s) => s.bEventId).sort()).toEqual(['B-N8', 'B-N9'])
    expect(p.every((s) => s.aMatchCount === 1 || s.bMatchCount === 1)).toBe(true)
    const rowForA6 = suggestions.find((s) => s.aEventId === 'A-N6' && s.bEventId === 'B-N9')!
    expect(rowForA6.distanceMin).toBe(9)
  })

  it('无效事件补正后以补正时刻参与配对（A-M4 → B-M5 07:30Z）', () => {
    const corrected: Record<string, EventDecision> = {
      'A-M4': {
        eventId: 'A-M4',
        type: 'correct',
        correctionUtcMs: Date.parse('2024-03-10T07:30:00Z'),
        correctionNote: '测试补正',
        decidedAt: '2024-01-01T00:00:00.000Z',
        fingerprint: 'fp',
      },
    }
    const sug = buildSuggestions(SAMPLE_EVENTS, resolveAll(), corrected, 10)
    const hit = sug.find((s) => s.aEventId === 'A-M4' && s.bEventId === 'B-M5')
    expect(hit).toBeTruthy()
    expect(hit?.aKey).toBe('A-M4#correction')
    expect(hit?.distanceMin).toBe(0)
  })

  it('容差收窄到 2 分钟后，12 分钟的 B-N9 不再生成建议', () => {
    const tight = buildSuggestions(SAMPLE_EVENTS, resolveAll(), {}, 2)
    expect(tight.find((s) => s.aEventId === 'A-N6' && s.bEventId === 'B-N9')).toBeUndefined()
    expect(tight.find((s) => s.aEventId === 'A-N6' && s.bEventId === 'B-N8')).toBeTruthy()
  })
})

describe('时区设置变更后旧确认失效', () => {
  it('指纹变化且候选时刻改变时，已确认行被标记 stale', () => {
    const fpOld = settingsFingerprint({ zoneA: ZONE_A, zoneB: ZONE_B })
    const fpNew = settingsFingerprint({ zoneA: 'UTC', zoneB: ZONE_B })
    expect(fpOld).not.toBe(fpNew)

    // 把甲站解释时区改成 UTC 后，A-N3 的候选变成 01:30Z 单候选
    const changed = resolveAll('UTC', ZONE_B)
    expect(changed.get('A-N3')?.status).toBe('ok')
    expect(changed.get('A-N3')?.candidates[0].utcMs).toBe(Date.parse('2024-11-03T01:30:00Z'))

    const suggestions = buildSuggestions(SAMPLE_EVENTS, changed, {}, 10)
    const pairId = 'A-N3#0|B-N3#explicit'
    // 旧确认记录的是旧时区下的 05:30Z
    const oldState: Record<string, PairState> = {
      [pairId]: {
        pairId,
        status: 'confirmed',
        decidedAt: '2024-01-01T00:00:00.000Z',
        fingerprint: fpOld,
        aUtcMs: Date.parse('2024-11-03T05:30:00Z'),
        bUtcMs: Date.parse('2024-11-03T05:30:00Z'),
        distanceMin: 0,
      },
    }
    const rows = buildPairRows(suggestions, oldState, fpNew, 10)
    const row = rows.find((r) => r.pairId === pairId)!
    expect(row.stale).toBe(true)
    expect(row.staleReasons.length).toBeGreaterThan(0)
  })

  it('容差收窄导致旧配对不再生成时，孤儿确认也带失效原因', () => {
    const fp = settingsFingerprint({ zoneA: ZONE_A, zoneB: ZONE_B })
    // A-N6 是朴素钟面且唯一映射，候选 key 为 A-N6#0；B-N9 是 UTC 戳，key 为 B-N9#explicit
    const realId = 'A-N6#0|B-N9#explicit'
    const stateMap: Record<string, PairState> = {
      [realId]: {
        pairId: realId,
        status: 'confirmed',
        fingerprint: fp,
        aUtcMs: Date.parse('2024-11-03T12:05:00Z'),
        bUtcMs: Date.parse('2024-11-03T12:14:00Z'),
        distanceMin: 9,
      },
    }
    const tightSuggestions = buildSuggestions(SAMPLE_EVENTS, resolveAll(), {}, 2)
    const rows = buildPairRows(tightSuggestions, stateMap, fp, 2)
    const orphan = rows.find((r) => r.pairId === realId)!
    expect(orphan.suggestion).toBeNull()
    expect(orphan.stale).toBe(true)
    expect(orphan.staleReasons.some((r) => r.includes('超出当前容差'))).toBe(true)
  })
})

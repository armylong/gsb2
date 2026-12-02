import { describe, expect, it } from 'vitest'
import { buildSampleDataset } from './sample'
import {
  hasKnownSupport,
  pointIn,
  revalidateMarker,
  strictOverlap,
  touching,
} from './geometry'
import { buildLookup } from './lookup'
import type { CoreMarker } from './types'

const ds = buildSampleDataset()

describe('区间相接与重叠必须可区分', () => {
  it('端点相接不算重叠', () => {
    const a = { from: 0, to: 2 }
    const b = { from: 2, to: 4 }
    expect(strictOverlap(a, b)).toBe(false)
    expect(touching(a, b)).toBe(true)
  })

  it('共享非零长度才算重叠（含浮点误差）', () => {
    expect(strictOverlap({ from: 7.0, to: 7.3 }, { from: 7.2999, to: 8 })).toBe(true)
    expect(strictOverlap({ from: 7.0, to: 7.3 }, { from: 7.3, to: 8 })).toBe(false)
    expect(pointIn(2, { from: 0, to: 2 })).toBe(true)
  })

  it('补取芯 S8 与原取芯缺段两侧实物的关系：与 S6/S7 相接而非重叠', () => {
    const s6 = ds.segments.find((s) => s.id === 'S6')!
    const s7 = ds.segments.find((s) => s.id === 'S7')!
    const s8 = ds.segments.find((s) => s.id === 'S8')!
    expect(touching(s6, s8)).toBe(true)
    expect(touching(s8, s7)).toBe(true)
    expect(strictOverlap(s6, s8)).toBe(false)
  })
})

describe('未知缺失不得猜测位置', () => {
  it('R2 回次内无实物的深度只标记 unknown-loss，不生成缺段区间', () => {
    const result = buildLookup({ from: 2, to: 4 }, ds.segments, ds.runs, ds.boxes)
    const unknown = result.rows.find((r) => r.kind === 'unknown-loss')
    expect(unknown).toBeTruthy()
    // 3.2–4.0 是未知缺失，不允许输出一个假装精确的缺段位置
    expect(unknown!.from).toBeCloseTo(3.2, 6)
    expect(unknown!.to).toBeCloseTo(4.0, 6)
    // 已知支撑判定：未知缺失区没有实物/已知缺段
    expect(hasKnownSupport({ from: 3.5, to: 3.5 }, ds.segments, [])).toBe(false)
  })

  it('R1 的已知缺段被标为 known-gap 并保留丈量位置', () => {
    const result = buildLookup({ from: 0, to: 2 }, ds.segments, ds.runs, ds.boxes)
    const gap = result.rows.find((r) => r.kind === 'known-gap')
    expect(gap).toBeTruthy()
    expect(gap!.from).toBeCloseTo(0.62, 6)
    expect(gap!.to).toBeCloseTo(0.86, 6)
  })
})

describe('补取芯：原取芯与补取记录同时可见、各自回到箱号', () => {
  it('7.0–7.3 查询同时列出缺段说明与补取实物 S8（箱 3）', () => {
    const result = buildLookup({ from: 7.0, to: 7.3 }, ds.segments, ds.runs, ds.boxes)
    const physical = result.rows.filter((r) => r.kind === 'physical')
    const segIds = physical.flatMap((r) => r.segments.map((s) => s.id))
    expect(segIds).toContain('S8')
    const boxCells = physical.flatMap((r) => r.boxCells)
    expect(boxCells.some((c) => c.includes('箱 3'))).toBe(true)
    const gap = result.rows.find((r) => r.kind === 'known-gap')
    expect(gap).toBeTruthy()
  })
})

describe('跨箱查找清单', () => {
  it('5.5–8.5 跨箱 1/2/3，按深度出行且汇总箱格', () => {
    const result = buildLookup({ from: 5.5, to: 8.5 }, ds.segments, ds.runs, ds.boxes)
    expect(result.crossesBoxes).toBe(true)
    expect(result.boxSummary.map((b) => b.boxName)).toEqual(['箱 1', '箱 2', '箱 3'])
    // 行按深度升序
    for (let i = 1; i < result.rows.length; i++) {
      expect(result.rows[i].from).toBeGreaterThanOrEqual(result.rows[i - 1].from)
    }
    // 相接边界 6.0 / 8.0 不产生重叠行
    expect(result.overlapRows.every((r) => r.alternatives.length > 0)).toBe(true)
  })

  it('查询落在无记录区给出 no-record', () => {
    const result = buildLookup({ from: 10.5, to: 11 }, ds.segments, ds.runs, ds.boxes)
    expect(result.rows.every((r) => r.kind === 'no-record')).toBe(true)
    expect(result.boxSummary).toHaveLength(0)
  })
})

describe('标记在更正后重算', () => {
  const base: Omit<CoreMarker, 'status'> = {
    id: 'M1',
    kind: 'locator',
    label: '测点',
    from: 1.0,
    to: 1.0,
    boxSnapshot: [],
    segSnapshot: ['S1'],
    coverageSnapshot: 0,
    createdAt: 0,
  }

  it('实物仍在 → ok', () => {
    const m = revalidateMarker({ ...base, status: 'ok' }, ds.segments, ds.runs, ds.boxes)
    expect(m.status).toBe('ok')
  })

  it('深度被改到未知缺失回次内 → uncertain，不给猜测位置', () => {
    const m = revalidateMarker(
      { ...base, from: 3.5, to: 3.5, status: 'ok' },
      ds.segments,
      ds.runs,
      ds.boxes,
    )
    expect(m.status).toBe('uncertain')
  })

  it('深度被改到记录之外 → invalid', () => {
    const m = revalidateMarker(
      { ...base, from: 12, to: 12, status: 'ok' },
      ds.segments,
      ds.runs,
      ds.boxes,
    )
    expect(m.status).toBe('invalid')
  })

  it('跨箱标记的箱集合变化 → invalid；未波及的标记保留', () => {
    const span: CoreMarker = {
      id: 'M2',
      kind: 'span',
      label: '跨箱段',
      from: 5.5,
      to: 8.5,
      boxSnapshot: ['B1', 'B2'], // 故意只存两箱，实际涉及三箱
      segSnapshot: ['S5', 'S6', 'S7', 'S8', 'S9'],
      coverageSnapshot: 3,
      status: 'ok',
      createdAt: 0,
    }
    const m = revalidateMarker(span, ds.segments, ds.runs, ds.boxes)
    expect(m.status).toBe('invalid')

    // 未受波及的另一个标记仍然有效
    const untouched = revalidateMarker(
      { ...base, id: 'M3', status: 'ok' },
      ds.segments,
      ds.runs,
      ds.boxes,
    )
    expect(untouched.status).toBe('ok')
  })

  it('段被缩短导致覆盖变化，即使箱集合不变也要判失效', () => {
    // 5.5–8.5 原本覆盖 S5..S9；把 S5 缩短到 5.1–5.8，箱集合仍含箱1
    const shrunk = {
      ...ds,
      segments: ds.segments.map((s) =>
        s.id === 'S5' ? { ...s, to: 5.8 } : s,
      ),
    }
    const span: CoreMarker = {
      id: 'M4',
      kind: 'span',
      label: '跨箱段',
      from: 5.5,
      to: 8.5,
      boxSnapshot: ['B1', 'B2', 'B3'],
      segSnapshot: ['S5', 'S6', 'S7', 'S8', 'S9'],
      coverageSnapshot: 3,
      status: 'ok',
      createdAt: 0,
    }
    const m = revalidateMarker(span, shrunk.segments, shrunk.runs, shrunk.boxes)
    expect(m.status).toBe('invalid')
    // 同一数据上，区间收进仍被覆盖的 6.0–8.5，则保持有效
    const safe: CoreMarker = {
      ...span,
      id: 'M5',
      from: 6.0,
      to: 8.5,
      boxSnapshot: ['B2', 'B3'],
      segSnapshot: ['S6', 'S7', 'S8', 'S9'],
      coverageSnapshot: 2.5,
    }
    expect(revalidateMarker(safe, shrunk.segments, shrunk.runs, shrunk.boxes).status).toBe('ok')
  })
})

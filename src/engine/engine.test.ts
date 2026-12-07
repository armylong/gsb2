import { describe, expect, it } from 'vitest'
import type { Sheet } from './types'
import { addrName } from './address'
import { recompute } from './sheet'
import { formulaText } from './formula'
import { parseFormula } from './parser'
import { extendRect, planFill, simulateFill } from './fill'
import { History } from './history'
import { buildExportMarkdown } from './exportDoc'
import { SAMPLE_ENTRIES } from './sample'

function put(sheet: Sheet, key: string, raw: string): void {
  sheet.set(key, { kind: 'empty', raw })
}
function load(rows: Record<string, string>): Sheet {
  const s: Sheet = new Map()
  for (const [k, v] of Object.entries(rows)) put(s, k, v)
  recompute(s)
  return s
}

describe('parser and evaluator', () => {
  it('parses + - * / and SUM, keeps precedence', () => {
    const p = parseFormula('=A1+B1*2')
    expect(p.ok).toBe(true)
    if (p.ok) expect(formulaText(p.ast)).toBe('=A1+B1*2')
  })
  it('evaluates direct and indirect deps', () => {
    const s = load({ A1: '2', A2: '=A1*3', A3: '=A2+1' })
    expect(s.get('A2')?.value).toBe(6)
    expect(s.get('A3')?.value).toBe(7)
  })
  it('updates dependents when source changes', () => {
    const s = load({ A1: '2', A2: '=A1*3', A3: '=A2+1' })
    put(s, 'A1', '5')
    recompute(s)
    expect(s.get('A2')?.value).toBe(15)
    expect(s.get('A3')?.value).toBe(16)
  })
  it('flags a ring and identifies its cells, then recovers', () => {
    const s = load({ A1: '=A2', A2: '=A1' })
    const r1 = recompute(s)
    expect(r1.cycles).toHaveLength(1)
    expect(r1.cycles[0].members.sort()).toEqual(['A1', 'A2'])
    expect(s.get('A1')?.cycleId).toBe(1)
    put(s, 'A2', '3')
    recompute(s)
    expect(s.get('A1')?.cycleId).toBeUndefined()
    expect(s.get('A1')?.value).toBe(3)
  })
  it('flags indirect dependents of a ring without blaming them', () => {
    const s = load({ A1: '=A2', A2: '=A1', A3: '=A1+1' })
    recompute(s)
    expect(s.get('A3')?.cycleId).toBeUndefined()
    expect(s.get('A3')?.blockedByCycle).toBe(true)
  })
  it('treats outside references as parse errors', () => {
    const p = parseFormula('=Z99')
    expect(p.ok).toBe(false)
  })
})

describe('anchors', () => {
  it('fills right/down with relative refs', () => {
    const s = load({ A1: '1', B1: '2', A2: '=A1+B1' })
    const src = extendRect({ r1: 2, c1: 1, r2: 2, c2: 1 }, 'down', 1)
    const plan = planFill(s, { r1: 2, c1: 1, r2: 2, c2: 1 }, src)
    expect(plan.targets[0].formula).toBe('=A2+B2')
  })
  it('keeps a locked column fixed', () => {
    const s = load({ A1: '1', B1: '2', A2: '10', B2: '20', A3: '=$A1+B1' })
    const plan = planFill(s, { r1: 3, c1: 1, r2: 3, c2: 1 }, { r1: 3, c1: 1, r2: 3, c2: 2 })
    expect(plan.targets[0].formula).toBe('=$A1+C1')
  })
  it('locks row and column independently', () => {
    const s = load({ A1: '1', B1: '2', A2: '10', B2: '20', B10: '=A$1+$B2' })
    const plan = planFill(s, { r1: 10, c1: 2, r2: 10, c2: 2 }, { r1: 10, c1: 2, r2: 11, c2: 2 })
    expect(plan.targets[0].formula).toBe('=A$1+$B3')
  })
  it('reports a fill that crosses the sheet edge', () => {
    const s = load({ J2: '=K2+1', K2: '5' })
    const plan = planFill(s, { r1: 2, c1: 10, r2: 2, c2: 10 }, { r1: 2, c1: 10, r2: 2, c2: 12 })
    expect(plan.targets).toHaveLength(2)
    expect(plan.targets[0].formula).toBe('=L2+1')
    expect(plan.targets[1].offSheet).not.toBeNull()
    expect(plan.targets[1].note).toContain('越过纸面边')
  })
  it('distinguishes overwrite from empty refs', () => {
    const s = load({ A1: '=B1', B1: '2', A2: '9' })
    const plan = planFill(s, { r1: 1, c1: 1, r2: 1, c2: 1 }, { r1: 1, c1: 1, r2: 2, c2: 1 })
    expect(plan.targets[0].overwrite).toBe(true)
    expect(plan.targets[0].note).toContain('覆盖')
  })
})

describe('fill simulation', () => {
  it('computes preview results', () => {
    const s = load({ A1: '2', A2: '3', B1: '=A1*2' })
    const plan = planFill(s, { r1: 1, c1: 2, r2: 1, c2: 2 }, { r1: 1, c1: 2, r2: 2, c2: 2 })
    const sim = simulateFill(s, plan)
    expect(sim.display.get('B2')).toBe('6')
  })
  it('warns when a fill would create a cycle', () => {
    const s = load({ A1: '=A1+1' })
    const plan = planFill(s, { r1: 1, c1: 1, r2: 1, c2: 1 }, { r1: 1, c1: 1, r2: 1, c2: 2 })
    const sim = simulateFill(s, plan)
    expect(sim.afterCycleCount).toBeGreaterThan(0)
  })
})

describe('undo', () => {
  it('restores formulas and overwritten numbers in one step', () => {
    const s = load({ A1: '1', B1: '=A1', A2: '7' })
    const plan = planFill(s, { r1: 1, c1: 2, r2: 1, c2: 2 }, { r1: 1, c1: 2, r2: 2, c2: 2 })
    const h = new History()
    const applied = plan.targets.map((t) => ({
      key: t.key,
      before: s.get(t.key) ?? { kind: 'empty' as const, raw: '' },
      afterRaw: t.formula,
    }))
    for (const a of applied) {
      if (a.afterRaw) s.set(a.key, { kind: 'empty', raw: a.afterRaw })
      else s.delete(a.key)
    }
    h.record('向下填充', applied)
    expect(h.canUndo).toBe(true)
    h.undo(s)
    expect(s.get('A2')?.raw).toBe('7')
    expect(s.get('B2')).toBeUndefined()
    recompute(s)
    expect(s.get('B1')?.value).toBe(1)
  })
})

describe('export', () => {
  it('produces a standalone checklist', () => {
    const s = load({ A1: '2', B1: '=A1*2', A2: '3' })
    const plan = planFill(s, { r1: 1, c1: 2, r2: 1, c2: 2 }, { r1: 1, c1: 2, r2: 2, c2: 2 })
    const sim = simulateFill(s, plan)
    const md = buildExportMarkdown({
      sheet: s,
      sourceRect: { r1: 1, c1: 2, r2: 1, c2: 2 },
      targetRect: { r1: 1, c1: 2, r2: 2, c2: 2 },
      preview: plan.targets.map((t) => ({
        key: t.key,
        source: addrName(t.source),
        dr: t.dr,
        dc: t.dc,
        formula: t.formula,
        note: t.note,
        before: t.beforeRaw,
        beforeResult: '',
        result: sim.display.get(t.key) ?? '',
      })),
      cycles: [],
      timestamp: '2026-12-08 10:00',
      title: '试填',
      applied: false,
      writtenCount: plan.targets.length,
      skippedCount: 0,
    })
    expect(md).toContain('公式核对单')
    expect(md).toContain('=A2*2')
  })
  it('sample has working formulas', () => {
    const s: Sheet = new Map()
    for (const e of SAMPLE_ENTRIES) put(s, e.key, e.raw)
    recompute(s)
    expect(s.get('D2')?.value).toBe(30)
    expect(s.get('E2')?.value).toBeCloseTo(25.5)
    expect(s.get('D7')?.value).toBe(30)
    expect(s.get('D10')?.value).toBe(37.5)
  })
})

describe('empty refs within the same fill', () => {
  it('does not warn about cells that the same fill supplies', () => {
    const s = load({ A1: '2', A2: '3', B1: '=A1*2' })
    const plan = planFill(s, { r1: 1, c1: 2, r2: 1, c2: 2 }, { r1: 1, c1: 2, r2: 2, c2: 2 })
    expect(plan.targets[0].emptyRefs).toEqual([])
  })
  it('still warns when the reference is genuinely outside the fill', () => {
    const s = load({ A1: '=B1', B1: '2' })
    const plan = planFill(s, { r1: 1, c1: 1, r2: 1, c2: 1 }, { r1: 1, c1: 1, r2: 1, c2: 2 })
    expect(plan.targets[0].emptyRefs).toEqual(['C1'])
  })
})

describe('rectangular source fill', () => {
  it('mirrors source rows when filling below a block', () => {
    const s = load({ A1: '1', B1: '2', A2: '=A1', B2: '=B1' })
    const plan = planFill(s, { r1: 1, c1: 1, r2: 2, c2: 2 }, { r1: 1, c1: 1, r2: 4, c2: 2 })
    const byKey = new Map(plan.targets.map((t) => [t.key, t]))
    // 两行源区向下填充时按整块重复：第 3 行来自第 1 行，第 4 行来自第 2 行
    expect(byKey.get('A3')?.formula).toBe('1')
    expect(byKey.get('A4')?.formula).toBe('=A3')
    expect(byKey.get('B4')?.formula).toBe('=B3')
  })
})

describe('errors', () => {
  it('reports division by zero without breaking neighbours', () => {
    const s = load({ A1: '0', A2: '=1/A1', A3: '=A2+5' })
    expect(s.get('A2')?.evalError).toContain('除数为 0')
    expect(s.get('A3')?.evalError).toContain('除数为 0')
  })
  it('propagates a ring through SUM and marks dependents blocked', () => {
    const s = load({ A1: '=SUM(A2:A3)', A2: '=A3+1', A3: '=A1' })
    recompute(s)
    expect(s.get('A1')?.cycleId).toBeDefined()
    expect(s.get('A2')?.cycleId).toBeDefined()
    expect(s.get('A3')?.cycleId).toBeDefined()
    put(s, 'A2', '4')
    recompute(s)
    // A3 = A1，A1 = SUM(A2:A3) = 4 + A1 —— 环还在，只是换了值，仍应报环
    expect(s.get('A1')?.cycleId ?? s.get('A1')?.blockedByCycle).toBeDefined()
  })
  it('rejects unsupported functions with a clear message', () => {
    const p = parseFormula('=AVERAGE(A1:A2)')
    expect(p.ok).toBe(false)
    if (!p.ok) expect(p.error).toContain('不支持的函数')
  })
})

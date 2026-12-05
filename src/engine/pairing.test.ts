import { describe, expect, it } from 'vitest'
import { ALL_STUDENT_IDS, SEED_RECORDS, STUDENTS } from './data'
import { buildHistoryIndex, edgeKeyOf, pairKey } from './history'
import { hasAnySolution, solvePlans } from './pairing'
import type { CandidatePlan, SolveInput } from './types'

function baseInput(overrides: Partial<SolveInput> = {}): SolveInput {
  return {
    students: STUDENTS,
    records: SEED_RECORDS,
    participantIds: ALL_STUDENT_IDS.slice(),
    removedIds: [],
    mustPairs: [],
    sepGroups: [],
    locks: [],
    seed: 42,
    preserve: null,
    topK: 6,
    ...overrides,
  }
}

/** 校验一个候选方案满足全部硬规则 */
function assertPlanHardRules(input: SolveInput, plan: CandidatePlan) {
  const active = new Set(input.participantIds.filter((id) => !input.removedIds.includes(id)))
  const used = new Set<string>()

  for (const p of plan.pairs) {
    expect(p.lead).not.toBe(p.respond)
    expect(active.has(p.lead)).toBe(true)
    expect(active.has(p.respond)).toBe(true)
    expect(used.has(p.lead), `${p.lead} 出现在两组里`).toBe(false)
    expect(used.has(p.respond), `${p.respond} 出现在两组里`).toBe(false)
    used.add(p.lead)
    used.add(p.respond)

    // 错开组内不得成对
    for (const g of input.sepGroups) {
      expect(g.memberIds.includes(p.lead) && g.memberIds.includes(p.respond)).toBe(false)
    }
  }

  // 所有必同组、锁定边都必须在方案里
  const planEdges = new Set(plan.pairs.map(edgeKeyOf))
  for (const m of input.mustPairs) expect(planEdges.has(pairKey(m.a, m.b))).toBe(true)
  for (const l of input.locks) expect(planEdges.has(pairKey(l.a, l.b))).toBe(true)

  // 人数与旁听
  if (active.size % 2 === 1) {
    expect(plan.observerId).toBeTruthy()
    expect(active.has(plan.observerId!)).toBe(true)
    expect(used.has(plan.observerId!)).toBe(false)
    expect(used.size).toBe(active.size - 1)
  } else {
    expect(plan.observerId).toBeUndefined()
    expect(used.size).toBe(active.size)
  }
}

describe('内置数据', () => {
  it('有 12 位熟悉程度不同的假名同学和两轮已确认记录', () => {
    expect(STUDENTS.length).toBe(12)
    expect(new Set(STUDENTS.map((s) => s.name)).size).toBe(12)
    const levels = new Set(STUDENTS.map((s) => s.level))
    expect(levels.size).toBeGreaterThanOrEqual(4)
    expect(SEED_RECORDS.length).toBe(2)
    for (const r of SEED_RECORDS) {
      expect(r.pairs.length).toBe(6)
      expect(r.reasons.length).toBeGreaterThan(5)
    }
  })

  it('两轮历史正好留下 6 个“没练过某个位置”的缺口', () => {
    const idx = buildHistoryIndex(SEED_RECORDS)
    // 只做起读的三人 → 没练过接读
    for (const id of ['s3', 's6', 's11']) {
      expect(idx.roleCount.get(id)?.respond ?? 0).toBe(0)
      expect((idx.roleCount.get(id)?.lead ?? 0) > 0).toBe(true)
    }
    // 只做接读的三人 → 没练过起读
    for (const id of ['s8', 's10', 's12']) {
      expect(idx.roleCount.get(id)?.lead ?? 0).toBe(0)
      expect((idx.roleCount.get(id)?.respond ?? 0) > 0).toBe(true)
    }
    // s1|s2 这对在两轮里都出现过（第二轮交换位置）
    expect(idx.edgeMap.get(pairKey('s1', 's2'))?.length).toBe(2)
  })
})

describe('默认排法', () => {
  it('枚举到大量合法排法，前 6 种都零历史重复且给满 6 人次新位置机会', () => {
    const res = solvePlans(baseInput())
    expect(res.feasible).toBe(true)
    expect(res.totalLegal).toBeGreaterThan(100)
    expect(res.plans).toHaveLength(6)
    for (const plan of res.plans) {
      assertPlanHardRules(baseInput(), plan)
      expect(plan.metrics.repeatCount).toBe(0)
      expect(plan.metrics.positionGain).toBe(6)
      expect(plan.repeatDetails).toHaveLength(0)
    }
  })

  it('相同名单、规则、抽签号得到完全相同的候选顺序', () => {
    const input = baseInput({ seed: 20261206 })
    const a = solvePlans(input)
    const b = solvePlans({ ...input })
    expect(b.plans.map((p) => p.key)).toEqual(a.plans.map((p) => p.key))
    expect(b.totalLegal).toBe(a.totalLegal)
  })

  it('不同抽签号下结果仍全部合法（号码只影响同分先后）', () => {
    for (const seed of [1, 7, 42, 9999, 20261206]) {
      const res = solvePlans(baseInput({ seed }))
      expect(res.feasible).toBe(true)
      for (const plan of res.plans) assertPlanHardRules(baseInput({ seed }), plan)
    }
  })
})

describe('硬约束', () => {
  it('必同组约定会出现在每个候选里，并把该历史重复对计入', () => {
    const input = baseInput({ mustPairs: [{ id: 'm1', a: 's1', b: 's2' }] })
    const res = solvePlans(input)
    expect(res.feasible).toBe(true)
    for (const plan of res.plans) {
      assertPlanHardRules(input, plan)
      expect(plan.metrics.repeatCount).toBeGreaterThanOrEqual(1)
    }
    // s1|s2 是历史重复对，最优方案只被迫重复这 1 对
    expect(res.plans[0].metrics.repeatCount).toBe(1)
    expect(res.plans[0].repeatDetails.map((d) => d.key)).toContain(pairKey('s1', 's2'))
  })

  it('错开组内任意两人不会同组', () => {
    const input = baseInput({ sepGroups: [{ id: 'g1', memberIds: ['s1', 's2', 's3', 's9'] }] })
    const res = solvePlans(input)
    expect(res.feasible).toBe(true)
    for (const plan of res.plans) assertPlanHardRules(input, plan)
  })

  it('11 人单数时明确有 1 人旁听，其余 10 人成对且不重复占组', () => {
    const input = baseInput({ participantIds: ALL_STUDENT_IDS.filter((id) => id !== 's12') })
    const res = solvePlans(input)
    expect(res.feasible).toBe(true)
    for (const plan of res.plans) {
      assertPlanHardRules(input, plan)
      expect(plan.observerId).toBeTruthy()
    }
  })

  it('空名单或只剩 1 人时给出不可行提示', () => {
    const res = solvePlans(baseInput({ participantIds: ['s1'] }))
    expect(res.feasible).toBe(false)
    expect(res.conflicts.length).toBeGreaterThan(0)
  })

  it('必同组与错开组直接矛盾时，诊断出具体冲突和两项撤法', () => {
    const input = baseInput({
      mustPairs: [{ id: 'm1', a: 's1', b: 's2' }],
      sepGroups: [{ id: 'g1', memberIds: ['s1', 's2', 's3'] }],
    })
    const res = solvePlans(input)
    expect(res.feasible).toBe(false)
    const c = res.conflicts.find((x) => x.kind === 'must-sep')
    expect(c).toBeTruthy()
    const actions = c!.fixes.map((f) => `${f.action}:${f.targetId}`)
    expect(actions).toContain('remove-must:m1')
    expect(actions).toContain('remove-sep:g1')
    expect(hasAnySolution(input)).toBe(false)
    // 撤掉错开组后立即可行
    expect(hasAnySolution({ ...input, sepGroups: [] })).toBe(true)
  })

  it('两条固定边共用一人时报一人占两组', () => {
    const input = baseInput({
      mustPairs: [{ id: 'm1', a: 's1', b: 's2' }],
      locks: [{ id: 'l1', a: 's2', b: 's3', lead: 's2', respond: 's3' }],
    })
    const res = solvePlans(input)
    expect(res.feasible).toBe(false)
    expect(res.conflicts.some((c) => c.kind === 'fixed-overlap')).toBe(true)
  })

  it('锁定对中的人被临时移出时，提示恢复人或解除锁定', () => {
    const input = baseInput({
      locks: [{ id: 'l1', a: 's1', b: 's2', lead: 's1', respond: 's2' }],
      removedIds: ['s1'],
    })
    const res = solvePlans(input)
    expect(res.feasible).toBe(false)
    const c = res.conflicts.find((x) => x.kind === 'missing-member')
    expect(c).toBeTruthy()
    const actions = c!.fixes.map((f) => `${f.action}:${f.targetId}`)
    expect(actions).toContain('restore-removed:s1')
    expect(actions).toContain('unlock:l1')
    // 恢复 s1 后可排
    expect(hasAnySolution({ ...input, removedIds: [] })).toBe(true)
    // 或解除锁定后可排
    expect(hasAnySolution({ ...input, locks: [] })).toBe(true)
  })
})

describe('锁定 + 临时移人 + 保住旧组', () => {
  it('移出上一版方案中某人后，第一名保住其余 5 组', () => {
    const first = solvePlans(baseInput())
    const old = first.plans[0]
    const removedId = old.pairs[0].lead
    const input = baseInput({
      removedIds: [removedId],
      preserve: { pairs: old.pairs.map((p) => ({ ...p })), observerId: old.observerId },
      seed: 42,
    })
    const res = solvePlans(input)
    expect(res.feasible).toBe(true)
    assertPlanHardRules(input, res.plans[0])
    expect(res.plans[0].metrics.preservedCount).toBe(5)
  })

  it('锁定一对后移走另一人：锁定边保留，其他旧组尽量保住', () => {
    const first = solvePlans(baseInput())
    const old = first.plans[0]
    const lockedPair = old.pairs[1]
    // 移走一个不在锁定对里的人
    const removedId = old.pairs.find((p) => p !== lockedPair)!.lead
    const input = baseInput({
      locks: [{
        id: 'lock-1',
        a: lockedPair.lead,
        b: lockedPair.respond,
        lead: lockedPair.lead,
        respond: lockedPair.respond,
      }],
      removedIds: [removedId],
      preserve: { pairs: old.pairs.map((p) => ({ ...p })), observerId: old.observerId },
    })
    const res = solvePlans(input)
    expect(res.feasible).toBe(true)
    const top = res.plans[0]
    expect(top.pairs.some((p) => edgeKeyOf(p) === edgeKeyOf(lockedPair))).toBe(true)
    assertPlanHardRules(input, top)
    // 6 组里 1 组因移人消失，锁定组 + 其余未受影响的 4 组都保住 → 5
    expect(top.metrics.preservedCount).toBe(5)
  })

  it('复杂组合（单数 + 错开组 + 必同组 + 抽签号）下结果确定且合法', () => {
    const input = baseInput({
      participantIds: ALL_STUDENT_IDS.filter((id) => !['s5', 's10'].includes(id)), // 10 人
      mustPairs: [{ id: 'm1', a: 's3', b: 's9' }],
      sepGroups: [{ id: 'g1', memberIds: ['s1', 's2', 's4'] }],
      seed: 777,
    })
    const r1 = solvePlans(input)
    const r2 = solvePlans({ ...input })
    expect(r1.feasible).toBe(true)
    expect(r2.plans.map((p) => p.key)).toEqual(r1.plans.map((p) => p.key))
    for (const p of r1.plans) assertPlanHardRules(input, p)
  })
})

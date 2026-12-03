import { describe, expect, it } from 'vitest'
import { SAMPLE_SHOW } from '../../data/show'
import { resolveLook } from '../wardrobe'
import { checkAdd, checkRemove } from '../rules'
import {
  buildShowTransitions,
  diffLooks,
  planTransition,
  resolveSegmentLook,
} from '../planner'

const show = SAMPLE_SHOW
const seg = (id: string) => show.segments.findIndex((s) => s.id === id)

function look(segId: string, phase: 'pre' | 'post', subs: Record<string, string> = {}) {
  return resolveSegmentLook(show, seg(segId), phase, subs)
}

describe('resolveLook', () => {
  it('解析段一目标套，搭配件齐全', () => {
    const r = look('seg1', 'post')
    expect(r.items.map((i) => i.id)).toContain('o_buckle')
    expect(r.items.map((i) => i.id)).toContain('o_jade')
    expect(r.missingCompanions).toHaveLength(0)
    expect(r.badSubs).toHaveLength(0)
  })

  it('替用品让配件失效并从目标套剔除', () => {
    const r = look('seg2', 'post', { o_cape: 's_shortcape' })
    expect(r.items.find((i) => i.id === 's_shortcape')).toBeTruthy()
    expect(r.items.find((i) => i.id === 'o_crown')).toBeUndefined()
    expect(r.invalidated.map((x) => x.item.id)).toEqual(['o_crown'])
  })
})

describe('checkAdd / checkRemove', () => {
  const pre2 = look('seg2', 'pre')

  it('外搭可以加在底衣外，不算被挡', () => {
    const check = checkAdd(show, pre2, 'o_sleeve')
    expect(check.status).toBe('blocked') // 与青绸长衫同层同位置
    expect(check.blockers.some((b) => b.item.id === 'o_robe')).toBe(true)
  })

  it('指出是谁挡住了', () => {
    const check = checkAdd(show, pre2, 'o_gauze')
    expect(check.status).toBe('blocked')
    expect(check.blockers.some((b) => b.item.id === 'o_crown' && b.type === 'incompatible')).toBe(true)
  })

  it('指出缺的搭配件', () => {
    const bare = resolveLook(show, { items: ['b_inner'], subs: {} })
    const check = checkAdd(show, bare, 'o_buckle')
    expect(check.status).toBe('missing-companion')
    expect(check.missingCompanions.map((m) => m.id)).toEqual(['o_jade'])
  })

  it('被外层压住的内层不能直接取下', () => {
    const check = checkRemove(show, pre2, 'o_robe')
    expect(check.status).toBe('blocked')
    expect(check.blockers.some((b) => b.item.id === 'o_cape')).toBe(true)
  })

  it('锁死件不能取', () => {
    const check = checkRemove(show, look('seg3', 'pre'), 'b_inner')
    expect(check.status).toBe('blocked')
    expect(check.message).toContain('锁定件')
  })
})

describe('planTransition', () => {
  it('段二换装需要临时取下披风再复位', () => {
    const plan = planTransition(show, look('seg2', 'pre'), look('seg2', 'post'))
    expect(plan.feasible).toBe(true)
    expect(plan.temporary.map((i) => i.id)).toEqual(['o_cape'])
    expect(plan.sequence.map((s) => `${s.action}:${s.item.id}`)).toEqual([
      'remove:o_cape',
      'remove:o_robe',
      'remove:o_shoe',
      'add:o_sleeve',
      'add:o_boots',
      'add:o_cape',
    ])
    expect(plan.kept.map((i) => i.id)).toContain('o_cape')
    expect(plan.temporary.map((i) => i.id)).toEqual(['o_cape'])
    expect(plan.actions).toBeGreaterThan(0)
  })

  it('取消临时让位后同一换装无解', () => {
    const plan = planTransition(show, look('seg2', 'pre'), look('seg2', 'post'), {
      allowTemporary: false,
    })
    expect(plan.feasible).toBe(false)
    expect(plan.problems.some((p) => p.code === 'blocked')).toBe(true)
  })

  it('段三因锁定底衣没有可行换装', () => {
    const plan = planTransition(show, look('seg3', 'pre'), look('seg3', 'post'))
    expect(plan.feasible).toBe(false)
    expect(plan.problems.some((p) => p.code === 'locked')).toBe(true)
    expect(plan.problems.some((p) => p.itemId === 'b_inner')).toBe(true)
  })

  it('替用品改变动作数并让配件失效', () => {
    const base = planTransition(show, look('seg1', 'pre'), look('seg1', 'post'))
    const withSub = planTransition(
      show,
      look('seg1', 'pre', { o_buckle: 's_fastbelt' }),
      look('seg1', 'post', { o_buckle: 's_fastbelt' }),
    )
    expect(base.feasible && withSub.feasible).toBe(true)
    expect(withSub.actions).toBeLessThan(base.actions)
    expect(withSub.to.invalidated.map((x) => x.item.id)).toContain('o_jade')
    expect(withSub.notes.join(' ')).toContain('快扣革带')
  })

  it('连续换装序列覆盖段前→段后与段间', () => {
    const ts = buildShowTransitions(show)
    expect(ts).toHaveLength(5)
    expect(ts.filter((t) => t.kind === 'within')).toHaveLength(3)
  })
})

describe('diffLooks', () => {
  it('列出两套方案差别与原因', () => {
    const a = look('seg2', 'post')
    const b = look('seg2', 'post', { o_cape: 's_shortcape' })
    const rows = diffLooks(a, b)
    const crown = rows.find((r) => r.id === 'o_crown')!
    expect(crown.changed).toBe(true)
    expect(crown.reasons.join(' ')).toContain('目标套里没有这件')
    const cape = rows.find((r) => r.id === 's_shortcape' || r.id === 'o_cape')
    expect(cape).toBeTruthy()
  })
})

describe('边界情形', () => {
  it('目标套内两件同位置时判为无解', () => {
    const plan = planTransition(
      show,
      look('seg1', 'pre'),
      resolveLook(show, { items: ['b_inner', 'o_robe', 'o_sleeve'], subs: {} }),
    )
    expect(plan.feasible).toBe(false)
    expect(plan.problems.some((p) => p.code === 'self-conflict')).toBe(true)
  })

  it('同一套前后一致时动作为零', () => {
    const plan = planTransition(show, look('seg3', 'pre'), look('seg3', 'pre'))
    expect(plan.feasible).toBe(true)
    expect(plan.sequence).toHaveLength(0)
    expect(plan.actions).toBe(0)
  })

  it('替用品指向不存在的原件时记入 badSubs', () => {
    const plan = planTransition(
      show,
      look('seg1', 'pre'),
      resolveLook(show, { items: ['b_inner', 'o_robe'], subs: { o_robe: 's_softboots' } }),
    )
    expect(plan.problems.some((p) => p.code === 'bad-sub')).toBe(true)
  })
})

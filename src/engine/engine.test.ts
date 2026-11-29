import { describe, expect, it } from 'vitest'
import { cabinetA, cabinetB } from '../data/cabinets'
import {
  applyAction,
  evaluate,
  exportStepSheet,
  initialStates,
  nextUid,
  simulate,
} from './engine'
import type { QueueStep } from './types'

function step(kind: QueueStep['kind'], partId: string, routeId?: string): QueueStep {
  return { uid: nextUid(), kind, partId, routeId }
}

describe('样柜A：中横档正面/侧面卡点', () => {
  it('初始状态下正面抽横档被挡住，卡点包含双门、双立柱', () => {
    const s0 = initialStates(cabinetA)
    const ev = evaluate(cabinetA, 'remove', 'a-rail', s0, 'a-rail-front')
    expect(ev.feasible).toBe(false)
    const rr = ev.routes!.find((r) => r.routeId === 'a-rail-front')!
    expect(rr.blockerIds.sort()).toEqual(['a-door-l', 'a-door-r', 'a-stile-l', 'a-stile-r'].sort())
    expect(rr.unsatisfiedGroups.length).toBe(4)
  })

  it('同一块横档从左侧抽只挡左侧板——换个拆法卡点只剩一块', () => {
    const s0 = initialStates(cabinetA)
    const ev = evaluate(cabinetA, 'remove', 'a-rail', s0, 'a-rail-left')
    expect(ev.feasible).toBe(false)
    const rr = ev.routes!.find((r) => r.routeId === 'a-rail-left')!
    expect(rr.blockerIds).toEqual(['a-left-side'])
  })

  it('柜门打开（不拆走）即满足二选一条件；门开着正面仍被立柱挡', () => {
    let s = initialStates(cabinetA)
    s = applyAction(s, 'open', 'a-door-l')
    s = applyAction(s, 'open', 'a-door-r')
    const front = evaluate(cabinetA, 'remove', 'a-rail', s, 'a-rail-front')
    expect(front.feasible).toBe(false)
    const rr = front.routes!.find((r) => r.routeId === 'a-rail-front')!
    // 门的两组已满足，剩两根立柱
    expect(rr.unsatisfiedGroups.length).toBe(2)

    s = applyAction(s, 'remove', 'a-stile-l')
    s = applyAction(s, 'remove', 'a-stile-r')
    expect(evaluate(cabinetA, 'remove', 'a-rail', s, 'a-rail-front').feasible).toBe(true)
  })

  it('左侧路线：门打开→取立柱→取侧板→抽出横档，全程可行', () => {
    let s = initialStates(cabinetA)
    s = applyAction(s, 'open', 'a-door-l')
    s = applyAction(s, 'remove', 'a-stile-l')
    expect(evaluate(cabinetA, 'remove', 'a-left-side', s).feasible).toBe(true)
    s = applyAction(s, 'remove', 'a-left-side')
    expect(evaluate(cabinetA, 'remove', 'a-rail', s, 'a-rail-left').feasible).toBe(true)
    // 右侧板、右立柱、右门都没动，正面依旧抽不出
    expect(evaluate(cabinetA, 'remove', 'a-rail', s, 'a-rail-front').feasible).toBe(false)
  })

  it('层板槽口被横档压住：横档不取，层板抽不动', () => {
    const s0 = initialStates(cabinetA)
    const ev = evaluate(cabinetA, 'remove', 'a-shelf', s0)
    expect(ev.feasible).toBe(false)
    expect(ev.reason).toContain('中横档')
  })
})

describe('样柜A：队列模拟与牵连标记', () => {
  it('第一步卡住时，无关步骤仍独立评估、单独可查', () => {
    const s0 = initialStates(cabinetA)
    const queue: QueueStep[] = [
      step('remove', 'a-rail', 'a-rail-front'), // blocked：门/立柱都挡
      step('remove', 'a-shelf'), // 条件里含横档 → 被第 1 步牵连
      step('remove', 'a-top'), // 与卡点无关、无条件 → 独立可做
      step('remove', 'a-bottom'), // 无关 → 独立可做
    ]
    const sim = simulate(cabinetA, queue, s0)
    expect(sim.steps[0].status).toBe('blocked')
    expect(sim.firstBlocked).toBe(0)
    expect(sim.steps[1].status).toBe('implicated')
    expect(sim.steps[1].causedByStep).toBe(0)
    expect(sim.steps[2].status).toBe('ok')
    expect(sim.steps[3].status).toBe('ok')
  })

  it('与卡点无关但自身条件不满足的步，独立判为 blocked 而非牵连', () => {
    const s0 = initialStates(cabinetA)
    const queue: QueueStep[] = [
      step('remove', 'a-rail', 'a-rail-left'), // blocked：左侧板挡
      step('remove', 'a-stile-r'), // 横档不在它的条件里；它自己被右门挡 → 独立 blocked
    ]
    const sim = simulate(cabinetA, queue, s0)
    expect(sim.steps[0].status).toBe('blocked')
    expect(sim.steps[1].status).toBe('blocked')
    expect(sim.steps[1].causedByStep).toBeUndefined()
  })

  it('完整左侧拆装路线全部走通', () => {
    const s0 = initialStates(cabinetA)
    const queue: QueueStep[] = [
      step('open', 'a-door-l'),
      step('remove', 'a-stile-l'),
      step('remove', 'a-left-side'),
      step('remove', 'a-rail', 'a-rail-left'),
      step('install', 'a-rail', 'a-rail-ileft'),
      step('install', 'a-left-side'),
      step('install', 'a-stile-l'),
      step('close', 'a-door-l'),
    ]
    const sim = simulate(cabinetA, queue, s0)
    expect(sim.steps.every((x) => x.status === 'ok')).toBe(true)
    expect(sim.firstBlocked).toBe(-1)
  })

  it('坏草案：门没开就取立柱（卡），后面取侧板被第1步牵连', () => {
    const s0 = initialStates(cabinetA)
    const queue: QueueStep[] = [
      step('remove', 'a-stile-l'), // blocked：门没让开
      step('remove', 'a-left-side'), // 条件含立柱 → implicated
      step('remove', 'a-bottom'), // 无关 → ok
    ]
    const sim = simulate(cabinetA, queue, s0)
    expect(sim.steps[0].status).toBe('blocked')
    expect(sim.steps[1].status).toBe('implicated')
    expect(sim.steps[1].causedByStep).toBe(0)
    expect(sim.steps[2].status).toBe('ok')
  })

  it('多余动作标 skipped-state，不算卡住', () => {
    let s = initialStates(cabinetA)
    s = applyAction(s, 'remove', 'a-top')
    const sim = simulate(cabinetA, [step('remove', 'a-top')], s)
    expect(sim.steps[0].status).toBe('skipped-state')
    expect(sim.firstBlocked).toBe(-1)
  })
})

describe('样柜A：重装预警', () => {
  it('先装横档会预警层板被挡；队列里后装层板时给出第几步预警', () => {
    let s = initialStates(cabinetA)
    s = applyAction(s, 'open', 'a-door-l')
    s = applyAction(s, 'open', 'a-door-r')
    s = applyAction(s, 'remove', 'a-stile-l')
    s = applyAction(s, 'remove', 'a-stile-r')
    s = applyAction(s, 'remove', 'a-rail')
    s = applyAction(s, 'remove', 'a-shelf')

    const ev = evaluate(cabinetA, 'install', 'a-rail', s, 'a-rail-ifront')
    expect(ev.feasible).toBe(true)
    expect(ev.warnings.some((w) => w.includes('下层板'))).toBe(true)

    const queue: QueueStep[] = [
      step('install', 'a-rail', 'a-rail-ifront'),
      step('install', 'a-shelf'),
    ]
    const sim = simulate(cabinetA, queue, s)
    expect(sim.steps[0].warnings.some((w) => w.includes('第 2 步'))).toBe(true)
    // 横档装回后压住槽口，层板装回确实不可行
    expect(sim.steps[1].status).toBe('blocked')
  })

  it('正确顺序（先层板后横档）无预警且全部走通', () => {
    let s = initialStates(cabinetA)
    s = applyAction(s, 'open', 'a-door-l')
    s = applyAction(s, 'open', 'a-door-r')
    s = applyAction(s, 'remove', 'a-stile-l')
    s = applyAction(s, 'remove', 'a-stile-r')
    s = applyAction(s, 'remove', 'a-rail')
    s = applyAction(s, 'remove', 'a-shelf')

    const queue: QueueStep[] = [step('install', 'a-shelf'), step('install', 'a-rail', 'a-rail-ifront')]
    const sim = simulate(cabinetA, queue, s)
    expect(sim.steps.every((x) => x.status === 'ok')).toBe(true)
    expect(sim.steps[1].warnings).toHaveLength(0)
  })
})

describe('样柜B：活动盖打开即让通道', () => {
  it('初始抽内横档：翻盖与抽屉两个条件组都缺', () => {
    const s0 = initialStates(cabinetB)
    const ev = evaluate(cabinetB, 'remove', 'b-rail', s0, 'b-rail-front')
    expect(ev.feasible).toBe(false)
    const rr = ev.routes!.find((r) => r.routeId === 'b-rail-front')!
    expect(rr.unsatisfiedGroups.length).toBe(2)
  })

  it('只打开翻盖还不够（抽屉是硬条件）；取出抽屉后即可抽出', () => {
    let s = initialStates(cabinetB)
    s = applyAction(s, 'open', 'b-flap')
    const mid = evaluate(cabinetB, 'remove', 'b-rail', s, 'b-rail-front')
    expect(mid.feasible).toBe(false)
    expect(mid.reason).toContain('抽屉')

    s = applyAction(s, 'remove', 'b-drawer')
    expect(evaluate(cabinetB, 'remove', 'b-rail', s, 'b-rail-front').feasible).toBe(true)
  })

  it('翻盖整件取走同样满足二选一条件', () => {
    let s = initialStates(cabinetB)
    s = applyAction(s, 'remove', 'b-flap')
    s = applyAction(s, 'remove', 'b-drawer')
    expect(evaluate(cabinetB, 'remove', 'b-rail', s, 'b-rail-front').feasible).toBe(true)
  })

  it('侧路线只看侧板，与翻盖/抽屉无关', () => {
    const s0 = initialStates(cabinetB)
    const ev = evaluate(cabinetB, 'remove', 'b-rail', s0, 'b-rail-left')
    expect(ev.feasible).toBe(false)
    expect(ev.routes!.find((r) => r.routeId === 'b-rail-left')!.blockerIds).toEqual([
      'b-left-side',
    ])
  })

  it('重装：先装横档会预警挡住抽屉，先抽屉后横档走通', () => {
    let s = initialStates(cabinetB)
    s = applyAction(s, 'open', 'b-flap')
    s = applyAction(s, 'remove', 'b-drawer')
    s = applyAction(s, 'remove', 'b-rail')

    const bad = simulate(
      cabinetB,
      [step('install', 'b-rail', 'b-rail-ifront'), step('install', 'b-drawer')],
      s,
    )
    expect(bad.steps[0].warnings.length).toBeGreaterThan(0)
    expect(bad.steps[1].status).toBe('blocked')

    const good = simulate(
      cabinetB,
      [step('install', 'b-drawer'), step('install', 'b-rail', 'b-rail-ifront')],
      s,
    )
    expect(good.steps.every((x) => x.status === 'ok')).toBe(true)
  })
})

describe('导出步骤单', () => {
  it('区分打开/取出/装回并标明路线与备注', () => {
    const history = [
      {
        seq: 1,
        kind: 'open' as const,
        partId: 'b-flap',
        partName: '上翻活动盖',
        at: Date.now(),
        note: '先开盖让通道',
      },
    ]
    const queue: QueueStep[] = [
      { ...step('remove', 'b-drawer'), note: '检查滑轨' },
      step('remove', 'b-rail', 'b-rail-front'),
    ]
    const text = exportStepSheet(cabinetB, history, queue)
    expect(text).toContain('【打开】')
    expect(text).toContain('【取出】')
    expect(text).toContain('路线：正面抽出')
    expect(text).toContain('备注：检查滑轨')
  })
})

describe('evaluate：无路线/错路线时的回退', () => {
  it('不传 routeId 时自动给出任意可行路线，不把按钮卡死', () => {
    let s = initialStates(cabinetA)
    s = applyAction(s, 'open', 'a-door-l')
    s = applyAction(s, 'remove', 'a-stile-l')
    s = applyAction(s, 'remove', 'a-left-side')
    // 不传 routeId：左侧路线客观可行，应被自动找到
    const ev = evaluate(cabinetA, 'remove', 'a-rail', s)
    expect(ev.feasible).toBe(true)
    // 传一个对当前状态不可行的路线 id，整体判定仍可通过 routes 自查
    const blocked = evaluate(cabinetA, 'remove', 'a-rail', s, 'a-rail-front')
    expect(blocked.feasible).toBe(false)
    expect(blocked.routes?.some((r) => r.feasible)).toBe(true)
  })

  it('没有任何可行路线时明确返回原因', () => {
    const s0 = initialStates(cabinetA)
    const ev = evaluate(cabinetA, 'remove', 'a-rail', s0)
    expect(ev.feasible).toBe(false)
    expect(ev.reason.length).toBeGreaterThan(0)
  })
})

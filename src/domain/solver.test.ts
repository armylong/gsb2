import { describe, expect, it } from 'vitest'
import { gridFromRows, type Targets } from './types'
import { projectViews, diffGrids } from './views'
import { evaluateTargets, satisfiesTargets, solveTargets, diffTilesBetween } from './solver'
import { PRESETS } from './presets'

function presetById(id: string) {
  const p = PRESETS.find((x) => x.id === id)!
  return p
}

describe('内置案例的求解判定', () => {
  it('无解案例判定为 unsat，且证据定位到顶视多余格与正视地面空格', () => {
    const p = presetById('unsat-demo')
    const report = evaluateTargets(p.targets)
    expect(report.verdict).toBe('unsat')
    expect(report.solutions).toHaveLength(0)
    expect(report.evidence.length).toBeGreaterThan(0)
    const keys = report.conflictKeys
    expect(keys).toContain('top:1:2') // 顶视 z=1 行 x=2 的多余格
    expect(keys).toContain('front:3:2') // 正视图底行 x=2 空格
    // 证据里至少有一条同时携带这两个格
    const cross = report.evidence.find((e) => e.kind === 'cross-bottom')
    expect(cross).toBeTruthy()
    expect(cross!.cells.some((c) => c.view === 'top' && c.r === 1 && c.c === 2)).toBe(true)
    expect(cross!.cells.some((c) => c.view === 'front' && c.r === 3 && c.c === 2)).toBe(true)
  })

  it('无解案例的开场试摆只在正视图底行 x=2 多出一格', () => {
    const p = presetById('unsat-demo')
    const actual = projectViews(p.seedHeights)
    const status = diffGrids(p.targets.front, actual.front)
    const extras: [number, number][] = []
    const missing: [number, number][] = []
    status.forEach((row, r) => row.forEach((k, c) => {
      if (k === 'extra') extras.push([r, c])
      if (k === 'missing') missing.push([r, c])
    }))
    expect(extras).toEqual([[3, 2]])
    expect(missing).toEqual([])
    // 顶视与侧视开场即吻合
    expect(diffGrids(p.targets.top, actual.top).flat().filter((s) => s === 'extra' || s === 'missing')).toHaveLength(0)
    expect(diffGrids(p.targets.side, actual.side).flat().filter((s) => s === 'extra' || s === 'missing')).toHaveLength(0)
  })

  it('唯一案例判定为 unique，唯一解就是开场摆法', () => {
    const p = presetById('unique-demo')
    const report = evaluateTargets(p.targets)
    expect(report.verdict).toBe('unique')
    expect(report.solutions).toHaveLength(1)
    const sol = report.solutions[0]
    expect(sol).toEqual(p.seedHeights)
    expect(satisfiesTargets(sol, p.targets)).toBe(true)
    // 三视图逐格一致
    const actual = projectViews(sol)
    expect(actual.front).toEqual(p.targets.front)
    expect(actual.side).toEqual(p.targets.side)
    expect(actual.top).toEqual(p.targets.top)
  })

  it('多解案例判定为 multiple，找到全部 7 种，A/B 差异 4 格且都满足目标', () => {
    const p = presetById('multi-demo')
    const report = evaluateTargets(p.targets)
    expect(report.verdict).toBe('multiple')
    expect(report.exhausted).toBe(true)
    // 2x2 高低标记矩阵满足每行/每列至少一个高点：4 个全高 + 4 个三高 + 2 个对角 = 7
    expect(report.solutions.length).toBe(7)
    for (const sol of report.solutions) {
      expect(satisfiesTargets(sol, p.targets)).toBe(true)
    }
    expect(report.pair).not.toBeNull()
    const a = report.solutions[report.pair!.a]
    const b = report.solutions[report.pair!.b]
    expect(diffTilesBetween(a, b)).toHaveLength(4)
    expect(report.diffTiles).toHaveLength(4)
    // 开场棋盘摆法本身是可行解
    expect(satisfiesTargets(p.seedHeights, p.targets)).toBe(true)
  })
})

describe('边界与手工目标', () => {
  it('全空目标只有全零一种摆法', () => {
    const t: Targets = {
      front: gridFromRows(['....', '....', '....', '....']),
      side: gridFromRows(['....', '....', '....', '....']),
      top: gridFromRows(['....', '....', '....', '....']),
    }
    const report = evaluateTargets(t)
    expect(report.verdict).toBe('unique')
    expect(report.solutions[0].flat().every((v) => v === 0)).toBe(true)
  })

  it('单个地面块 (x=0,z=0) 的目标唯一且映射方向正确', () => {
    const t: Targets = {
      front: gridFromRows(['....', '....', '....', '#...']), // 底行最左 x=0
      side: gridFromRows(['....', '....', '....', '...#']), // z=0 -> 侧视最右列 c=3
      top: gridFromRows(['#...', '....', '....', '....']), // z=0 顶行 r=0
    }
    const report = evaluateTargets(t)
    expect(report.verdict).toBe('unique')
    expect(report.solutions[0][0][0]).toBe(1)
    expect(report.solutions[0].flat().filter((v) => v > 0)).toHaveLength(1)
  })

  it('正视“上层有影、底层空”是重力矛盾，判无解并给重力证据', () => {
    // 真正矛盾：r2(y1) 有，r3(y0) 空；顶视/侧视全空
    const bad: Targets = {
      front: gridFromRows(['....', '....', '.#..', '....']),
      side: gridFromRows(['....', '....', '....', '....']),
      top: gridFromRows(['....', '....', '....', '....']),
    }
    const report = evaluateTargets(bad)
    expect(report.verdict).toBe('unsat')
    const g = report.evidence.find((e) => e.kind === 'gravity-front')
    expect(g).toBeTruthy()
    expect(g!.cells).toEqual([
      { view: 'front', r: 2, c: 1 },
      { view: 'front', r: 3, c: 1 },
    ])
  })

  it('三视图全满是高自由目标，求解器快速给出 >=24 个可行解且都满足', () => {
    const full = ['####', '####', '####', '####']
    const t: Targets = {
      front: gridFromRows(full),
      side: gridFromRows(full),
      top: gridFromRows(full),
    }
    const res = solveTargets(t, 24)
    expect(res.solutions.length).toBe(24)
    for (const sol of res.solutions.slice(0, 5)) expect(satisfiesTargets(sol, t)).toBe(true)
  })
})

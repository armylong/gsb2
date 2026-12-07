import { describe, expect, it } from 'vitest'
import { visitsAtHole, projectFromJSON, projectToJSON } from './storage'
import { presetTwoThreads } from './presets'

describe('同孔多次穿过', () => {
  it('12 号孔汇总两根线共四次穿过,顺序号各自独立', () => {
    const project = presetTwoThreads()
    const visits = visitsAtHole(project, 12)
    expect(visits).toHaveLength(4)
    const blue = visits.filter((v) => v.threadId === 't-blue')
    const orange = visits.filter((v) => v.threadId === 't-orange')
    expect(blue).toHaveLength(2)
    expect(orange).toHaveLength(2)
    expect(blue.map((v) => v.order)).toEqual([7, 8])
    expect(orange.map((v) => v.order)).toEqual([2, 4])
  })

  it('没有线经过的孔返回空列表', () => {
    expect(visitsAtHole(presetTwoThreads(), 1)).toEqual([])
  })
})

describe('数据往返', () => {
  it('导出再导入得到等价布样', () => {
    const project = presetTwoThreads()
    const text = projectToJSON(project)
    const back = projectFromJSON(text)
    expect(back.cols).toBe(project.cols)
    expect(back.threads).toHaveLength(project.threads.length)
    expect(back.knots[0].holeId).toBe(12)
  })

  it('导入非法方向时报错', () => {
    const broken = JSON.stringify({
      cols: 2,
      rows: 2,
      threads: [{ id: 't', name: 'x', color: '#000', stitches: [{ id: 's', holeId: 1, dir: 'sideways' }] }],
      knots: [],
    })
    expect(() => projectFromJSON(broken)).toThrow()
  })
})

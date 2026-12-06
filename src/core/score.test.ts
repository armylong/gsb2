import { describe, expect, it } from 'vitest'
import { expandScore } from './engine'
import { validateScore } from './validation'
import { buildExercise } from './presets'
import {
  beginPicker,
  deleteMeasure,
  handleCardClick,
  loadExercise,
  reorderMeasure,
  renameMeasure,
  state,
  updateMark,
} from './store'
import type { Mark, Measure } from './types'

function labelsOf(expansion: ReturnType<typeof expandScore>): string[] {
  return expansion.steps.map((s) => s.label)
}

describe('内置练习一：两遍换结尾', () => {
  const { measures, marks } = buildExercise('ex1')

  it('校验无问题', () => {
    expect(validateScore(measures, marks)).toEqual([])
  })

  it('展开为 16 个位置，顺序正确', () => {
    const exp = expandScore(measures, marks)
    expect(labelsOf(exp)).toEqual([
      '1', '2', '3', '4', '5', '6', '7', '8',
      '1', '2', '3', '4', '5', '6',
      '9', '10',
    ])
    expect(exp.steps).toHaveLength(16)
  })

  it('跳转边依次是 volta-jump 与 volta-skip，位置正确', () => {
    const exp = expandScore(measures, marks)
    expect(exp.jumpEntries.map((j) => j.entry.kind)).toEqual([
      'volta-jump',
      'volta-skip',
    ])
    expect(exp.jumpEntries.map((j) => j.pos)).toEqual([9, 15])
    expect(exp.jumpEntries[0].entry.fromMeasureId).toBe('ex1-m8')
    expect(exp.jumpEntries[0].entry.toMeasureId).toBe('ex1-m1')
    expect(exp.jumpEntries[1].entry.toMeasureId).toBe('ex1-m9')
  })

  it('每小节的出现位置可查；第一/第二房只读一次', () => {
    const exp = expandScore(measures, marks)
    expect(exp.positionsByMeasure['ex1-m1']).toEqual([1, 9])
    expect(exp.positionsByMeasure['ex1-m7']).toEqual([7])
    expect(exp.positionsByMeasure['ex1-m8']).toEqual([8])
    expect(exp.positionsByMeasure['ex1-m9']).toEqual([15])
    expect(exp.positionsByMeasure['ex1-m10']).toEqual([16])
  })

  it('第二遍共同段的步骤带第 2 遍上下文，第二房带 phase=second', () => {
    const exp = expandScore(measures, marks)
    const pos9 = exp.steps[8] // 第二次出现的小节 1
    expect(pos9.frames[0]).toMatchObject({ kind: 'volta', pass: 2, phase: 'body' })
    const pos15 = exp.steps[14] // 第二房小节 9
    expect(pos15.frames[0]).toMatchObject({ kind: 'volta', pass: 2, phase: 'second' })
    const pos7 = exp.steps[6]
    expect(pos7.frames[0]).toMatchObject({ kind: 'volta', pass: 1, phase: 'first' })
  })
})

describe('内置练习二：外层换结尾 + 内层简单反复', () => {
  const { measures, marks } = buildExercise('ex2')

  it('校验无问题（嵌套合法）', () => {
    expect(validateScore(measures, marks)).toEqual([])
  })

  it('展开为 19 个位置，内层反复在两次外层遍中各走两圈', () => {
    const exp = expandScore(measures, marks)
    expect(labelsOf(exp)).toEqual([
      '1',
      '2', '3', '4', '3', '4', '5', '6', '7',
      '2', '3', '4', '3', '4', '5', '8', '9',
      '10', '11',
    ])
    expect(exp.steps).toHaveLength(19)
  })

  it('四条跳转边的类型与位置按演奏顺序排列', () => {
    const exp = expandScore(measures, marks)
    expect(exp.jumpEntries.map((j) => `${j.pos}:${j.entry.kind}`)).toEqual([
      '5:repeat-jump',
      '10:volta-jump',
      '13:repeat-jump',
      '16:volta-skip',
    ])
  })

  it('内层小节 3/4 各出现 4 次，引子与两房、尾声只读一次', () => {
    const exp = expandScore(measures, marks)
    expect(exp.positionsByMeasure['ex2-m3']).toEqual([3, 5, 11, 13])
    expect(exp.positionsByMeasure['ex2-m4']).toEqual([4, 6, 12, 14])
    for (const id of ['ex2-m1', 'ex2-m6', 'ex2-m7', 'ex2-m8', 'ex2-m9', 'ex2-m10', 'ex2-m11']) {
      expect(exp.positionsByMeasure[id]).toHaveLength(1)
    }
  })

  it('嵌套上下文帧栈正确：外层第 2 遍 + 内层第 2 圈', () => {
    const exp = expandScore(measures, marks)
    const step = exp.steps[12] // pos13：外层第二遍中内层第二圈的小节 3
    expect(step.frames).toHaveLength(2)
    expect(step.frames[0]).toMatchObject({ markId: 'ex2-v1', pass: 2 })
    expect(step.frames[1]).toMatchObject({ markId: 'ex2-r1', pass: 2 })
  })
})

describe('校验：错误要指出具体记号', () => {
  function mkMeasures(n: number, prefix = 't'): Measure[] {
    return Array.from({ length: n }, (_, i) => ({ id: `${prefix}-m${i + 1}`, label: String(i + 1) }))
  }

  it('目标被删除：报 missing-target 并带 markId', () => {
    const measures = mkMeasures(4)
    const marks: Mark[] = [
      { id: 'r1', kind: 'repeat', name: '甲', startId: 't-m1', endId: 't-m9' },
    ]
    const issues = validateScore(measures, marks)
    expect(issues.find((i) => i.code === 'missing-target')?.markId).toBe('r1')
    expect(issues[0].message).toContain('甲')
    expect(issues[0].message).toContain('反复终点')
  })

  it('首尾交叉：报 order-cross', () => {
    const measures = mkMeasures(4)
    const marks: Mark[] = [
      { id: 'r1', kind: 'repeat', name: '交叉记号', startId: 't-m4', endId: 't-m1' },
    ]
    const issues = validateScore(measures, marks)
    expect(issues.some((i) => i.code === 'order-cross' && i.markId === 'r1')).toBe(true)
  })

  it('结尾范围重叠：报 ending-overlap 并点名两个记号', () => {
    const measures = mkMeasures(8)
    const marks: Mark[] = [
      {
        id: 'v1', kind: 'volta', name: '记号甲',
        startId: 't-m1', firstStartId: 't-m2', firstEndId: 't-m3',
        secondStartId: 't-m4', secondEndId: 't-m5',
      },
      {
        id: 'v2', kind: 'volta', name: '记号乙',
        startId: 't-m3', firstStartId: 't-m4', firstEndId: 't-m5',
        secondStartId: 't-m6', secondEndId: 't-m6',
      },
    ]
    const issues = validateScore(measures, marks)
    const overlap = issues.find((i) => i.code === 'ending-overlap')
    expect(overlap).toBeTruthy()
    expect(overlap?.message).toContain('记号甲')
    expect(overlap?.message).toContain('记号乙')
  })

  it('两房不紧邻：报 ending-gap', () => {
    const measures = mkMeasures(8)
    const marks: Mark[] = [
      {
        id: 'v1', kind: 'volta', name: '隔房',
        startId: 't-m1', firstStartId: 't-m2', firstEndId: 't-m3',
        secondStartId: 't-m6', secondEndId: 't-m7',
      },
    ]
    const issues = validateScore(measures, marks)
    expect(issues.some((i) => i.code === 'ending-gap' && i.markId === 'v1')).toBe(true)
  })

  it('内层记号横跨外层段落：报 nesting-conflict', () => {
    const measures = mkMeasures(10)
    const marks: Mark[] = [
      {
        id: 'v1', kind: 'volta', name: '外层',
        startId: 't-m1', firstStartId: 't-m6', firstEndId: 't-m7',
        secondStartId: 't-m8', secondEndId: 't-m9',
      },
      // 内层反复从共同段的 m4 跨到第一房的 m6
      { id: 'r1', kind: 'repeat', name: '越界内层', startId: 't-m4', endId: 't-m6' },
    ]
    const issues = validateScore(measures, marks)
    expect(issues.some((i) => i.code === 'nesting-conflict' && i.markId === 'r1')).toBe(true)
  })
})

describe('store 联动：移动跟随 id、非法时保留上次有效展开、点选建记号', () => {
  it('移动小节后记号与展开仍跟着原小节', () => {
    loadExercise('ex2')
    reorderMeasure('ex2-m1', 'ex2-m11', 'after')
    expect(state.issues).toEqual([])
    expect(state.expansion).not.toBeNull()
    const exp = state.expansion!
    expect(exp.steps[0].measureId).toBe('ex2-m2')
    expect(exp.steps[exp.steps.length - 1].measureId).toBe('ex2-m1')
    expect(exp.steps).toHaveLength(19)
    // 引子 m1 从开头移到末尾后，其余位置整体前移一位；m3 仍出现 4 次。
    expect(exp.positionsByMeasure['ex2-m3']).toEqual([2, 4, 10, 12])
    expect(exp.positionsByMeasure['ex2-m1']).toEqual([19])
  })

  it('删除被引用小节后报错，但保留上次有效展开供比对；重载恢复', () => {
    loadExercise('ex1')
    const goodLength = state.expansion!.steps.length
    deleteMeasure('ex1-m8')
    expect(state.configInvalid).toBe(true)
    expect(state.issues.some((i) => i.code === 'missing-target' && i.markId === 'ex1-v1')).toBe(true)
    // 保留的仍是 16 步的旧展开
    expect(state.expansion!.steps).toHaveLength(goodLength)
    expect(state.expansion!.steps[7].measureId).toBe('ex1-m8')

    loadExercise('ex1')
    expect(state.configInvalid).toBe(false)
    expect(state.issues).toEqual([])
    expect(state.expansion!.steps).toHaveLength(16)
  })

  it('下拉框把记号改成交叉后进入非法态，改回后重新展开', () => {
    loadExercise('ex1')
    updateMark('ex1-v1', { firstEndId: 'ex1-m2' })
    expect(state.configInvalid).toBe(true)
    expect(state.issues.some((i) => i.code === 'order-cross')).toBe(true)
    expect(state.expansion!.steps).toHaveLength(16) // 旧结果保留
    updateMark('ex1-v1', { firstEndId: 'ex1-m8' })
    expect(state.configInvalid).toBe(false)
    expect(state.issues).toEqual([])
    expect(state.expansion!.steps).toHaveLength(16)
  })

  it('重命名小节后展开文案同步，稳定 id 与位置不变', () => {
    loadExercise('ex1')
    renameMeasure('ex1-m8', '第八节')
    expect(state.expansion!.steps[7].label).toBe('第八节')
    expect(state.expansion!.steps[7].measureId).toBe('ex1-m8')
    expect(state.expansion!.steps).toHaveLength(16)
  })

  it('谱面向导：点选两个端点创建简单反复并正确展开', () => {
    loadExercise('blank')
    beginPicker('repeat')
    handleCardClick('blank-m2')
    expect(state.picker?.step).toBe(1)
    // 终点早于起点：拒绝并提示，步骤不前进
    handleCardClick('blank-m1')
    expect(state.picker?.step).toBe(1)
    expect(state.picker?.error).toContain('起点之前')
    // 重新点合法终点
    handleCardClick('blank-m5')
    expect(state.picker).toBeNull()
    expect(state.marks).toHaveLength(1)
    const mark = state.marks[0]
    expect(mark.kind).toBe('repeat')
    if (mark.kind === 'repeat') {
      expect(mark.startId).toBe('blank-m2')
      expect(mark.endId).toBe('blank-m5')
    }
    expect(state.issues).toEqual([])
    expect(state.expansion!.steps.map((s) => s.label)).toEqual([
      '1', '2', '3', '4', '5', '2', '3', '4', '5', '6', '7', '8',
    ])
  })
})

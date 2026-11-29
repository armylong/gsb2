import { beforeEach, describe, expect, it } from 'vitest'
import { useStore } from './useStore'
import { getDoc } from '../engine/samples'
import { stitch } from '../engine/stitch'
import type { StitchKind } from '../engine/types'

beforeEach(() => {
  localStorage.clear()
})

describe('走行器', () => {
  it('从第一行走到末行, 走行顺序按读法方向, 并针连吃两针', () => {
    const s = useStore()
    s.switchDoc('flat-demo')
    expect(s.walker.rowIndex).toBe(0)

    const row0 = s.rows.value[0]
    // 第一行从左向右, 第一格是普通针
    expect(s.currentCell.value?.visualIndex).toBe(0)
    s.stepCell(1)
    // 走到 DEC 格并确认它会连吃两针(连续两次 stepCell 都停在同一格)
    const decCell = row0.cells.find((c) => c.stitch.kind === 'DEC')!
    s.gotoCell(decCell)
    expect(s.currentCell.value?.key).toBe(decCell.key)
    s.stepCell(1)
    expect(s.currentCell.value?.key).toBe(decCell.key) // 还在并针格
    s.stepCell(1)
    expect(s.currentCell.value?.key).not.toBe(decCell.key) // 下一针才离开

    // 一路走到行尾再进入下一行(用独立函数读当前格, 避免 while 把类型收窄成 never)
    const currentKey = (): string | null => s.currentCell.value?.key ?? null
    while (currentKey()) s.stepCell(1)
    s.stepCell(1)
    expect(s.walker.rowIndex).toBe(1)
    expect(s.walker.consumed).toBe(0)
    // 第二行从右向左: 当前格是视觉最右的一格
    const rtlRow = s.rows.value[1]
    expect(currentKey()).toBe(rtlRow.cells[rtlRow.cells.length - 1].key)

    // 直接走到末行
    s.gotoRow(s.rows.value.length - 1)
    expect(s.walker.rowIndex).toBe(s.rows.value.length - 1)
  })

  it('点击格子能把走行器定位到该格起点', () => {
    const s = useStore()
    s.switchDoc('flat-demo')
    const target = s.rows.value[2].cells[4]
    s.gotoCell(target)
    expect(s.walker.rowIndex).toBe(2)
    expect(s.currentCell.value?.key).toBe(target.key)
  })
})

describe('试改 / 采用 / 撤回', () => {
  it('试改不落地时原稿展开不变, 采用后才改针数, 撤回可还原', () => {
    const s = useStore()
    s.switchDoc('flat-demo')
    const beforeAfter = s.originalBuild.value.rows[2].after

    s.startTrial('f3')
    expect(s.hasDraft.value).toBe(true)
    // 草稿末尾再加一个加针
    s.draftAddStitch('INC')
    // 原稿展开对象不受影响
    expect(s.originalBuild.value.rows[2].after).toBe(beforeAfter)
    // 工作稿已出现分歧
    expect(s.divergenceRow.value).toBe(2)
    // 回看原稿时界面显示原稿
    s.viewOriginal.value = true
    expect(s.displayedBuild.value).toBe(s.originalBuild.value)
    s.viewOriginal.value = false

    s.adoptTrial()
    expect(s.hasDraft.value).toBe(false)
    // 新增 INC: 每份多吃 1 多吐 2, 重复 2 份 → 需求多 2, 行后多 4
    expect(s.workingBuild.value.rows[2].after).toBe(beforeAfter + 4)
    expect(s.workingBuild.value.rows[2].needed).toBe(
      s.originalBuild.value.rows[2].needed + 2,
    )
    expect(s.committedEdits.value).toHaveLength(1)

    s.undoAdopt()
    expect(s.workingBuild.value.rows[2].after).toBe(beforeAfter)
    expect(s.committedEdits.value).toHaveLength(0)
  })

  it('放弃试改不影响工作稿', () => {
    const s = useStore()
    s.switchDoc('flat-demo')
    s.startTrial('f1')
    s.draftAddStitch('DEC')
    s.discardTrial()
    expect(s.hasDraft.value).toBe(false)
    expect(s.hasEdits.value).toBe(false)
    expect(s.divergenceRow.value).toBe(-1)
  })

  it('改重复份数: 工作稿按新份数核算并在第一行暴露起针对不上', () => {
    const s = useStore()
    s.switchDoc('flat-demo')
    s.startTrial('f1')
    s.draft.repeat = 3
    const trialRow = s.workingBuild.value.rows[0]
    expect(trialRow.repeat).toBe(3)
    expect(trialRow.needed).toBe(2 + 3 * 6)
    expect(trialRow.issues.some((i) => i.code === 'caston-mismatch')).toBe(true)
    // 其它行仍是默认两份
    expect(s.workingBuild.value.rows[1].repeat).toBe(2)
    s.adoptTrial()
    expect(s.workingBuild.value.rows[0].repeat).toBe(3)
  })

  it('记号可改可删, 减一格并针后需求针数减少 2', () => {
    const s = useStore()
    s.switchDoc('flat-demo')
    s.startTrial('f1')
    const decIdx = s.draft.motif.findIndex((x) => x.kind === 'DEC')
    s.draftSetKind(decIdx, 'K' as StitchKind)
    expect(s.draft.motif[decIdx].kind).toBe('K')
    const neededBefore = s.workingBuild.value.rows[0].needed
    s.draftRemoveStitch(decIdx)
    // 删掉的是普通针(吃1), 两份共少 2
    expect(s.workingBuild.value.rows[0].needed).toBe(neededBefore - 2)
  })

  it('重复采用同一行时旧修改被覆盖而不是叠加, 撤回栈正确', () => {
    const s = useStore()
    s.switchDoc('flat-demo')
    s.startTrial('f1')
    s.draftAddStitch('K')
    s.adoptTrial()
    s.startTrial('f1')
    s.draftAddStitch('K')
    s.adoptTrial()
    expect(s.committedEdits.value.filter((e) => e.rowId === 'f1')).toHaveLength(1)
    expect(s.undoStack.value).toHaveLength(2)
    s.undoAdopt()
    expect(s.committedEdits.value.filter((e) => e.rowId === 'f1')).toHaveLength(1)
  })
})

describe('织作进度与重新确认', () => {
  it('进度可记可清, 按样图独立持久化', () => {
    const s = useStore()
    s.switchDoc('flat-demo')
    s.gotoRow(1)
    s.stepCell(1)
    s.markProgress()
    expect(s.progress.value).toEqual({ rowIndex: 1, consumed: expect.any(Number) })

    const s2 = useStore()
    expect(s2.progress.value.rowIndex).toBe(1) // 新 store 从 localStorage 读到

    s.switchDoc('circular-demo')
    expect(s.progress.value.rowIndex).toBe(-1) // 另一份样图独立
  })

  it('只改尚未织的行不触发重确认', () => {
    const s = useStore()
    s.switchDoc('flat-demo')
    s.gotoRow(1)
    s.markProgress() // 已织到第 2 行
    s.startTrial('f4') // 改第 4 行(未织)
    s.draftAddStitch('INC')
    s.adoptTrial()
    expect(s.reconfirm.value).toBeNull()
  })

  it('改到进度之前的针数时亮出第一个需要重新确认的格子', () => {
    const s = useStore()
    s.switchDoc('flat-demo')
    s.gotoRow(2)
    s.markProgress() // 已织到第 3 行
    // 在第 1 行把一个普通针改成加针, 针数链从第 1 行就变
    s.startTrial('f1')
    s.draftSetKind(0, 'INC')
    s.adoptTrial()
    const spot = s.reconfirm.value
    expect(spot).not.toBeNull()
    expect(spot!.rowIndex).toBe(0)
    expect(spot!.cell).not.toBeNull()
  })

  it('练习稿第二行第 2 份花样标溢出, 第一份照常', () => {
    const s = useStore()
    s.switchDoc('practice-broken')
    const b2 = s.workingBuild.value.rows[1]
    expect(b2.segmentIssues[0].overflow).toBe(false)
    expect(b2.segmentIssues[1].overflow).toBe(true)
  })
})

describe('样图内置内容', () => {
  it('内置往返和顺向两张样图且都能从头展开到末行', () => {
    expect(getDoc('flat-demo').mode).toBe('flat')
    expect(getDoc('circular-demo').mode).toBe('circular')
    const s = useStore()
    for (const id of ['flat-demo', 'circular-demo', 'practice-broken']) {
      s.switchDoc(id)
      expect(s.rows.value.at(-1)?.cells.length).toBeGreaterThan(0)
    }
  })

  it('往返样图包含只占一格却吃两针的并针和吃一吐二的加针', () => {
    const s = useStore()
    s.switchDoc('flat-demo')
    const all = s.workingBuild.value.rows.flatMap((r) => r.cells.map((c) => c.stitch))
    const dec = all.find((x) => x.kind === 'DEC')!
    const inc = all.find((x) => x.kind === 'INC')!
    expect(dec.consumes).toBe(2)
    expect(dec.produces).toBe(1)
    expect(inc.consumes).toBe(1)
    expect(inc.produces).toBe(2)
    void stitch
  })
})

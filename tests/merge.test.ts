import { describe, expect, it } from 'vitest'
import { exercises } from '../src/merge/exercises'
import {
  buildMergedOutput,
  conflictSnapshot,
  diffBranch,
  reapplyResolutions,
  threeWayMerge,
} from '../src/merge/merge'
import type { AutoBlock, ConflictBlock, Para, Resolution, ThreeWayDoc } from '../src/merge/types'

function para(id: string, text: string): Para {
  return { id, text }
}

function blocksOf(doc: ThreeWayDoc): { autos: AutoBlock[]; conflicts: ConflictBlock[] } {
  const blocks = threeWayMerge(doc)
  return {
    autos: blocks.filter((b): b is AutoBlock => b.kind === 'auto'),
    conflicts: blocks.filter((b): b is ConflictBlock => b.kind === 'conflict'),
  }
}

function findConflict(blocks: ConflictBlock[], blockId: string): ConflictBlock {
  const block = blocks.find((b) => b.blockId === blockId)
  if (!block) throw new Error(`conflict ${blockId} not found`)
  return block
}

function findAuto(blocks: AutoBlock[], blockId: string): AutoBlock {
  const block = blocks.find((b) => b.blockId === blockId)
  if (!block) throw new Error(`auto block ${blockId} not found`)
  return block
}

describe('threeWayMerge — 单侧改动自动进预览', () => {
  it('一侧改段落另一侧没动 → 自动合并', () => {
    const doc: ThreeWayDoc = {
      base: [para('B1', '原文')],
      ours: [para('B1', '小林改了')],
      theirs: [para('B1', '原文')],
    }
    const { autos, conflicts } = blocksOf(doc)
    expect(conflicts).toHaveLength(0)
    expect(findAuto(autos, 'B:B1').reason).toBe('ours-modified')
  })

  it('一侧删段落另一侧没动 → 自动接受删除', () => {
    const doc: ThreeWayDoc = {
      base: [para('B1', '要删的段'), para('B2', '保留段')],
      ours: [para('B2', '保留段')],
      theirs: [para('B1', '要删的段'), para('B2', '保留段')],
    }
    const { autos, conflicts } = blocksOf(doc)
    expect(conflicts).toHaveLength(0)
    expect(findAuto(autos, 'B:B1').reason).toBe('ours-deleted')
    expect(findAuto(autos, 'B:B1').paras).toHaveLength(0)
  })

  it('仅一侧新增段落 → 自动进入', () => {
    const doc: ThreeWayDoc = {
      base: [para('B1', '锚点')],
      ours: [para('B1', '锚点'), para('NEW-1', '小林新增')],
      theirs: [para('B1', '锚点')],
    }
    const { autos, conflicts } = blocksOf(doc)
    expect(conflicts).toHaveLength(0)
    expect(findAuto(autos, 'I:B1').reason).toBe('ours-inserted')
  })
})

describe('threeWayMerge — 必须人工判断的冲突', () => {
  it('两边都改且不一致 → modify-modify，展示原文和两份修改', () => {
    const doc: ThreeWayDoc = {
      base: [para('B1', '原文')],
      ours: [para('B1', '小林版本')],
      theirs: [para('B1', '老王版本')],
    }
    const { conflicts } = blocksOf(doc)
    expect(conflicts).toHaveLength(1)
    const c = conflicts[0]
    expect(c.conflict).toBe('modify-modify')
    expect(c.baseParas[0].text).toBe('原文')
    expect(c.oursParas[0].text).toBe('小林版本')
    expect(c.theirsParas[0].text).toBe('老王版本')
  })

  it('一边删段另一边改段 → delete-modify（两个方向都覆盖）', () => {
    const doc: ThreeWayDoc = {
      base: [para('B1', '原文'), para('B2', '第二段')],
      ours: [para('B2', '第二段')],
      theirs: [para('B1', '修订版'), para('B2', '第二段')],
    }
    const { conflicts } = blocksOf(doc)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].conflict).toBe('delete-modify')
    expect(conflicts[0].oursDeleted).toBe(true)
    expect(conflicts[0].theirsParas[0].text).toBe('修订版')

    const reverse: ThreeWayDoc = {
      base: [para('B1', '原文')],
      ours: [para('B1', '小林修订')],
      theirs: [],
    }
    const c2 = blocksOf(reverse).conflicts[0]
    expect(c2.conflict).toBe('delete-modify')
    expect(c2.theirsDeleted).toBe(true)
  })

  it('同一锚点两边新增不同内容 → insert-clash', () => {
    const doc: ThreeWayDoc = {
      base: [para('B1', '锚点')],
      ours: [para('B1', '锚点'), para('NEW-A', '小林加的')],
      theirs: [para('B1', '锚点'), para('NEW-B', '老王加的')],
    }
    const { conflicts } = blocksOf(doc)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].conflict).toBe('insert-clash')
    expect(conflicts[0].blockId).toBe('I:B1')
  })
})

describe('threeWayMerge — 不需要人工判断的“双方都动了”', () => {
  it('同一改动两边各做一次（内容相同）→ 去重保留一份', () => {
    const doc: ThreeWayDoc = {
      base: [para('B1', '含错别字段')],
      ours: [para('B1', '修正后的段')],
      theirs: [para('B1', '修正后的段')],
    }
    const { autos, conflicts } = blocksOf(doc)
    expect(conflicts).toHaveLength(0)
    expect(findAuto(autos, 'B:B1').reason).toBe('same-change-both')
  })

  it('两边在相邻位置（不同锚点）新增 → 各自自动进入，按原文顺序拼合', () => {
    const doc: ThreeWayDoc = {
      base: [para('B1', '第一段'), para('B2', '第二段')],
      ours: [para('B1', '第一段'), para('NEW-O', '小林加在第一段后'), para('B2', '第二段')],
      theirs: [para('B1', '第一段'), para('B2', '第二段'), para('NEW-T', '老王加在第二段后')],
    }
    const { autos, conflicts } = blocksOf(doc)
    expect(conflicts).toHaveLength(0)
    const ordered = autos.filter((b) => b.reason === 'ours-inserted' || b.reason === 'theirs-inserted')
    expect(ordered.map((b) => b.blockId)).toEqual(['I:B1', 'I:B2'])
  })

  it('同位置新增相同内容 → 去重保留一份', () => {
    const doc: ThreeWayDoc = {
      base: [para('B1', '锚点')],
      ours: [para('B1', '锚点'), para('NEW-1', '两边都加的同一句')],
      theirs: [para('B1', '锚点'), para('NEW-1', '两边都加的同一句')],
    }
    const { autos, conflicts } = blocksOf(doc)
    expect(conflicts).toHaveLength(0)
    expect(findAuto(autos, 'I:B1').reason).toBe('insert-same-both')
  })

  it('两边都删同一段 → 自动接受删除', () => {
    const doc: ThreeWayDoc = {
      base: [para('B1', '要删')],
      ours: [],
      theirs: [],
    }
    const { autos, conflicts } = blocksOf(doc)
    expect(conflicts).toHaveLength(0)
    expect(findAuto(autos, 'B:B1').reason).toBe('delete-clean')
  })
})

describe('内置练习一：全场景集成校验', () => {
  const ex = exercises[0]
  const { autos, conflicts } = blocksOf(ex.doc)

  it('冲突数量与类型符合设计', () => {
    expect(conflicts.map((c) => c.blockId).sort()).toEqual(['B:B4', 'B:B5', 'B:B6', 'I:B7'])
    expect(findConflict(conflicts, 'B:B4').conflict).toBe('delete-modify')
    expect(findConflict(conflicts, 'B:B5').conflict).toBe('delete-modify')
    expect(findConflict(conflicts, 'B:B6').conflict).toBe('modify-modify')
    expect(findConflict(conflicts, 'I:B7').conflict).toBe('insert-clash')
  })

  it('相同修改去重、相邻新增自动拼合', () => {
    expect(findAuto(autos, 'B:B7').reason).toBe('same-change-both')
    expect(findAuto(autos, 'I:START').reason).toBe('ours-inserted')
    // NEW-B 挂在 B7 锚点但与 ours 的 NEW-C/NEW-D 同锚点 → 整块进冲突，
    // 同文本的 NEW-C 不再单独产生自动块，符合“同锚点整体要人判断”的设计
  })

  it('未解决时输出带占位段且 resolved=false，全部解决后 resolved=true', () => {
    const initial = reapplyResolutions(threeWayMerge(ex.doc), [])
    const out0 = buildMergedOutput(initial)
    expect(out0.resolved).toBe(false)
    expect(out0.placeholderByPara.size).toBe(conflicts.length)

    const resolutions: Resolution[] = conflicts.map((c) => ({
      blockId: c.blockId,
      choice: 'ours',
      texts: c.oursParas.map((p) => p.text),
      snapshot: conflictSnapshot(c),
    }))
    const solved = reapplyResolutions(threeWayMerge(ex.doc), resolutions)
    const out1 = buildMergedOutput(solved)
    expect(out1.resolved).toBe(true)
    expect(out1.placeholderByPara.size).toBe(0)
    // 手工删除（空文本决定）也能进最终输出
    expect(buildMergedOutput(solved).paragraphs.length).toBeGreaterThan(0)
  })
})

describe('reapplyResolutions — 决定续用与过期重审', () => {
  const ex = exercises[0]
  const initialConflicts = threeWayMerge(ex.doc).filter(
    (b): b is ConflictBlock => b.kind === 'conflict',
  )
  const saved: Resolution[] = initialConflicts.map((c) => ({
    blockId: c.blockId,
    choice: 'ours',
    texts: c.oursParas.map((p) => p.text),
    snapshot: conflictSnapshot(c),
  }))

  it('目标分支追加提交后：未受影响的决定续上，受影响的标记过期', () => {
    const followup = ex.followup!.doc
    const state = reapplyResolutions(threeWayMerge(followup), saved)
    // B6 被 theirs 再次修改 → 过期；其余冲突块快照不变 → 续用
    expect(state.stale.has('B:B6')).toBe(true)
    expect(state.resolutions.has('B:B4')).toBe(true)
    expect(state.resolutions.has('B:B5')).toBe(true)
    expect(state.resolutions.has('I:B7')).toBe(true)
    expect(state.resolutions.has('B:B6')).toBe(false)
    // 新增的 NEW-F 自动进入，不影响旧决定
    const autoIds = state.blocks.filter((b) => b.kind === 'auto').map((b) => b.blockId)
    expect(autoIds).toContain('I:B10')
  })

  it('冲突块消失时旧决定进入 vanished，不再参与输出', () => {
    // 构造一个 theirs 回退到与 ours 完全一致的文档，所有冲突消失
    const calmDoc: ThreeWayDoc = {
      base: ex.doc.base,
      ours: ex.doc.ours,
      theirs: ex.doc.ours,
    }
    const state = reapplyResolutions(threeWayMerge(calmDoc), saved)
    expect(state.vanished.length).toBe(saved.length)
    expect(buildMergedOutput(state).resolved).toBe(true)
  })
})

describe('diffBranch', () => {
  it('按分支文档顺序给出 unchanged/modified/added，删除项在末尾标出', () => {
    const base = [para('B1', '一'), para('B2', '二')]
    const side = [para('B1', '一改'), para('NEW', '新增')]
    const entries = diffBranch(base, side)
    expect(entries.map((e) => [e.paraId, e.type])).toEqual([
      ['B1', 'modified'],
      ['NEW', 'added'],
      ['B2', 'deleted'],
    ])
  })
})

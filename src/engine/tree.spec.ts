import { describe, expect, it } from 'vitest'
import { BUILTIN_MANUALS } from '../data/manuals'
import type { DropTarget } from '../types'
import { ROOT_ID } from '../types'
import {
  applyMoveTree,
  compareTrees,
  computeStepTarget,
  contiguousBlock,
  createInitialDoc,
  evaluateMove,
  findNode,
  flattenPages,
} from './tree'

const m1 = BUILTIN_MANUALS.find((m) => m.id === 'm1-safety')!
const m2 = BUILTIN_MANUALS.find((m) => m.id === 'm2-club')!

function docM1(expanded: string[] = m1.defaultExpanded) {
  return createInitialDoc(m1.tree, expanded, 'm1-c1')
}

describe('内置手册数据', () => {
  it('两套手册都存在，且各有 2~3 层章嵌套与多张单页', () => {
    expect(BUILTIN_MANUALS).toHaveLength(2)
    for (const m of [m1, m2]) {
      const pages = flattenPages(m.tree)
      expect(pages.length).toBeGreaterThanOrEqual(10)
      const depths = pages.map((p) => p.depth)
      expect(Math.max(...depths)).toBeGreaterThanOrEqual(2) // 至少三层章（页位于 depth>=2）
      const fixed = pages.filter((p) => p.node.fixed)
      expect(fixed.length).toBeGreaterThanOrEqual(3) // 开篇 + 紧急 + 至少一个分隔页
    }
  })

  it('手册一开篇与紧急联络位于发布序列首尾', () => {
    const ids = flattenPages(m1.tree).map((p) => p.id)
    expect(ids[0]).toBe('m1-opening')
    expect(ids[ids.length - 1]).toBe('m1-emergency')
  })

  it('手册二含两张章内固定分隔页', () => {
    const dividerIds = flattenPages(m2.tree)
      .filter((p) => p.node.fixed?.kind === 'divider')
      .map((p) => p.id)
    expect(dividerIds).toEqual(['m2-fd1', 'm2-fd2'])
  })
})

describe('练习一：多选相邻页放入折叠章', () => {
  it('m1-p4 / m1-p5 在全书顺序里相邻', () => {
    const pages = flattenPages(docM1().tree)
    const block = contiguousBlock(pages, ['m1-p4', 'm1-p5'])
    expect(block?.map((p) => p.id)).toEqual(['m1-p4', 'm1-p5'])
  })

  it('把两页整体放入折叠的 m1-c2 章尾是合法移动，并建议展开目标章', () => {
    const d = docM1(['m1-c1', 'm1-c1-1']) // m1-c2 不在展开列表
    const target: DropTarget = { type: 'into', chapterId: 'm1-c2', where: 'end' }
    const result = evaluateMove(d, ['m1-p4', 'm1-p5'], target)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('应当放行')

    const c2 = findNode(result.tree, 'm1-c2')
    expect(c2).not.toBeNull()
    expect(c2!.node.children?.at(-2)?.id).toBe('m1-p4')
    expect(c2!.node.children?.at(-1)?.id).toBe('m1-p5')
    expect(result.expanded).toContain('m1-c2')

    const seq = flattenPages(result.tree).map((p) => p.id)
    expect(seq.indexOf('m1-p4')).toBeGreaterThan(seq.indexOf('m1-p11'))
    // 固定页相对归属不变
    expect(seq.indexOf('m1-opening')).toBe(0)
    expect(seq.lastIndexOf('m1-emergency')).toBe(seq.length - 1)
  })

  it('只选不相邻的页时拒绝整组移动', () => {
    const d = docM1()
    const target: DropTarget = { type: 'into', chapterId: 'm1-c2', where: 'end' }
    const result = evaluateMove(d, ['m1-p1', 'm1-p4'], target)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason.code).toBe('not-contiguous')
  })
})

describe('练习二：误越固定分隔页', () => {
  it('把 m1-p2 拖到分隔页另一侧（p3 之前）被 divider 规则拦截', () => {
    const d = docM1(['m1-c1', 'm1-c1-1'])
    const target: DropTarget = { type: 'gap', parentId: 'm1-c1', anchorId: 'm1-p3', where: 'before' }
    const result = evaluateMove(d, ['m1-p2'], target)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason.code).toBe('cross-barrier')
      expect(result.reason.rule?.ruleId).toBe('rule-divider-m1-fd1')
      expect(result.reason.barrierNodeId).toBe('m1-fd1')
    }
  })

  it('直接放到固定分隔页之后同样被同一条规则拦截', () => {
    const d = docM1(['m1-c1', 'm1-c1-1'])
    const target: DropTarget = { type: 'gap', parentId: 'm1-c1', anchorId: 'm1-fd1', where: 'after' }
    const result = evaluateMove(d, ['m1-p2'], target)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason.rule?.ruleId).toBe('rule-divider-m1-fd1')
  })

  it('在分隔页同侧移动（p2 插到 p1 之前）合法', () => {
    const d = docM1(['m1-c1', 'm1-c1-1'])
    const target: DropTarget = { type: 'gap', parentId: 'm1-c1', anchorId: 'm1-p1', where: 'before' }
    const result = evaluateMove(d, ['m1-p2'], target)
    expect(result.ok).toBe(true)
    if (result.ok) {
      const c1 = findNode(result.tree, 'm1-c1')!
      expect(c1.node.children?.[0].id).toBe('m1-p2')
      expect(c1.node.children?.[1].id).toBe('m1-p1')
    }
  })

  it('试图插到开篇固定页之前被开篇规则拦截', () => {
    const d = docM1()
    const target: DropTarget = { type: 'gap', parentId: ROOT_ID, anchorId: 'm1-opening', where: 'before' }
    const result = evaluateMove(d, ['m1-p1'], target)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason.rule?.ruleId).toBe('rule-opening-m1')
  })

  it('试图插到紧急联络固定页之后被紧急规则拦截', () => {
    const d = docM1()
    const target: DropTarget = { type: 'gap', parentId: ROOT_ID, anchorId: 'm1-emergency', where: 'after' }
    const result = evaluateMove(d, ['m1-p11'], target)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason.rule?.ruleId).toBe('rule-emergency-m1')
  })

  it('直接移动固定分隔页自身被 fixed-self 拦截', () => {
    const d = docM1()
    const target: DropTarget = { type: 'gap', parentId: 'm1-c1', anchorId: 'm1-p3', where: 'before' }
    const result = evaluateMove(d, ['m1-fd1'], target)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason.code).toBe('fixed-self')
  })

  it('手册二跨越 m2-fd2 的移动被对应规则拦截', () => {
    const d = createInitialDoc(m2.tree, m2.defaultExpanded, 'm2-c2')
    // m2-p8 在 fd2 之前，想插到 m2-p9（fd2 之后）之前 → 跨越
    const target: DropTarget = { type: 'gap', parentId: 'm2-c2', anchorId: 'm2-p9', where: 'before' }
    const result = evaluateMove(d, ['m2-p8'], target)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason.rule?.ruleId).toBe('rule-divider-m2-fd2')
  })
})

describe('键盘步长落点', () => {
  it('焦点页 p2 下移一格的落点正好是分隔页之后（会被规则拦截）', () => {
    const d = docM1(['m1-c1', 'm1-c1-1'])
    const pages = flattenPages(d.tree)
    const block = contiguousBlock(pages, ['m1-p2'])!
    const target = computeStepTarget(d.tree, block, 1)
    expect(target).toEqual({ type: 'gap', parentId: 'm1-c1', anchorId: 'm1-fd1', where: 'after' })
  })

  it('p5 下移一格越过章内最后一页 p6，落点跨出子章回到第一章', () => {
    const d = docM1(['m1-c1', 'm1-c1-1'])
    const pages = flattenPages(d.tree)
    const block = contiguousBlock(pages, ['m1-p5'])!
    const target = computeStepTarget(d.tree, block, 1)
    expect(target).toEqual({ type: 'gap', parentId: 'm1-c1', anchorId: 'm1-p6', where: 'after' })
    const result = evaluateMove(d, ['m1-p5'], target!)
    expect(result.ok).toBe(true)
  })

  it('第一页继续上移返回 null（边界）', () => {
    const d = docM1()
    const pages = flattenPages(d.tree)
    const firstMovable = pages.find((p) => !p.node.fixed)!
    const block = contiguousBlock(pages, [firstMovable.id])!
    // 开篇固定页是全书第一页；把开篇作为焦点时没有前一页
    const openingBlock = contiguousBlock(pages, ['m1-opening'])!
    expect(computeStepTarget(d.tree, openingBlock, -1)).toBeNull()
    expect(firstMovable.id).toBe('m1-p1')
    void block
  })
})

describe('前后对比分类', () => {
  it('以精确 movedIds 为准：真正移动的页标 moved，被挤改号的页标 renumbered', () => {
    const before = docM1().tree
    const applied = applyMoveTree(before, ['m1-p2'], {
      type: 'gap',
      parentId: 'm1-c1',
      anchorId: 'm1-p1',
      where: 'before',
    })
    const rows = compareTrees(before, applied.tree, ['m1-p2'])
    const moved = rows.find((r) => r.id === 'm1-p2')!
    const pushed = rows.find((r) => r.id === 'm1-p1')!
    expect(moved.status).toBe('moved')
    expect(moved.oldNo).toBe(3)
    expect(moved.newNo).toBe(2)
    expect(pushed.status).toBe('renumbered')
    expect(pushed.oldNo).toBe(2)
    expect(pushed.newNo).toBe(3)
  })

  it('结构性基线对比也能找出跨章移动的两页，且不改号的稳定页为 same/renumbered', () => {
    const before = docM1().tree
    const applied = applyMoveTree(before, ['m1-p4', 'm1-p5'], {
      type: 'into',
      chapterId: 'm1-c2',
      where: 'end',
    })
    const rows = compareTrees(before, applied.tree)
    const byId = new Map(rows.map((r) => [r.id, r]))
    expect(byId.get('m1-p4')?.status).toBe('moved')
    expect(byId.get('m1-p5')?.status).toBe('moved')
    // 开篇与紧急没有移动
    expect(['same', 'renumbered']).toContain(byId.get('m1-opening')?.status)
    expect(['same', 'renumbered']).toContain(byId.get('m1-emergency')?.status)
  })
})

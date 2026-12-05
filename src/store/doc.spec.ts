import { beforeEach, describe, expect, it } from 'vitest'
import {
  activeDoc,
  commitMove,
  redo,
  replaceDocForPractice,
  saveActive,
  store,
  undo,
} from './doc'
import { startDrill } from '../practice/drills'
import { createInitialDoc } from '../engine/tree'
import { BUILTIN_MANUALS } from '../data/manuals'
import type { DocState } from '../types'

/** node 测试环境没有 localStorage，给一个内存实现供保存用例使用 */
const memoryStorage = new Map<string, string>()
;(globalThis as unknown as { localStorage: Storage }).localStorage = {
  get length() {
    return memoryStorage.size
  },
  clear: () => memoryStorage.clear(),
  getItem: (k: string) => (memoryStorage.has(k) ? memoryStorage.get(k)! : null),
  key: (i: number) => Array.from(memoryStorage.keys())[i] ?? null,
  removeItem: (k: string) => void memoryStorage.delete(k),
  setItem: (k: string, v: string) => void memoryStorage.set(k, v),
} as Storage

const m1 = BUILTIN_MANUALS.find((m) => m.id === 'm1-safety')!

function scenarioDoc(): DocState {
  const doc = createInitialDoc(m1.tree, ['m1-c1', 'm1-c1-1'], 'm1-c1')
  doc.selection = ['m1-p2']
  doc.focusedId = 'm1-p2'
  return doc
}

beforeEach(() => {
  memoryStorage.clear()
  replaceDocForPractice('m1-safety', scenarioDoc())
})

describe('store 移动 / 撤销 / 重做', () => {
  it('合法移动提交一组历史，撤销时连层级顺序与展开/选区一起恢复', () => {
    const target = { type: 'gap' as const, parentId: 'm1-c1', anchorId: 'm1-p1', where: 'before' as const }
    const result = commitMove({ movedIds: ['m1-p2'], target })
    expect(result).toBe('committed')

    const doc = activeDoc()
    const c1Children = doc.tree.find((n) => n.id === 'm1-c1')!.children!
    expect(c1Children[0].id).toBe('m1-p2')
    expect(doc.selection).toEqual(['m1-p2'])
    expect(store.sessions['m1-safety'].past).toHaveLength(1)

    expect(undo()).toBe(true)
    const restored = activeDoc()
    const restoredC1 = restored.tree.find((n) => n.id === 'm1-c1')!.children!
    expect(restoredC1[0].id).toBe('m1-p1')
    // 撤销快照里的展开状态与选区一并回来
    expect(restored.expanded).toEqual(['m1-c1', 'm1-c1-1'])
    expect(restored.selection).toEqual(['m1-p2'])

    expect(redo()).toBe(true)
    const redoneC1 = activeDoc().tree.find((n) => n.id === 'm1-c1')!.children!
    expect(redoneC1[0].id).toBe('m1-p2')
  })

  it('被规则拦截时不产生历史、不清选区，并记录拦截原因', () => {
    const target = { type: 'gap' as const, parentId: 'm1-c1', anchorId: 'm1-p3', where: 'before' as const }
    const result = commitMove({ movedIds: ['m1-p2'], target })
    expect(result).toBe('blocked')
    expect(store.sessions['m1-safety'].past).toHaveLength(0)
    expect(activeDoc().selection).toEqual(['m1-p2'])
    expect(store.blockedNotice?.rule?.ruleId).toBe('rule-divider-m1-fd1')
  })

  it('保存写入 localStorage 并更新基线', () => {
    commitMove({
      movedIds: ['m1-p2'],
      target: { type: 'gap', parentId: 'm1-c1', anchorId: 'm1-p1', where: 'before' },
    })
    saveActive()
    const raw = memoryStorage.get('workshop-toc-reorder:v1')
    expect(raw).toBeTruthy()
    const shape = JSON.parse(raw!)
    expect(shape.version).toBe(1)
    expect(shape.activeManualId).toBe('m1-safety')
    const savedTree = shape.manuals['m1-safety'].tree
    const c1 = savedTree.find((n: { id: string }) => n.id === 'm1-c1')
    expect(c1.children[0].id).toBe('m1-p2')
    expect(store.baselines['m1-safety'].find((n) => n.id === 'm1-c1')?.children?.[0].id).toBe('m1-p2')
  })
})

describe('两个练习的自动判定', () => {
  it('练习一：多选两页拖入折叠章后判定成功', () => {
    startDrill('d1-multi-into-collapsed')
    expect(store.practice?.drillId).toBe('d1-multi-into-collapsed')
    expect(activeDoc().selection).toEqual(['m1-p4', 'm1-p5'])
    expect(activeDoc().expanded).not.toContain('m1-c2')

    const result = commitMove({
      movedIds: ['m1-p4', 'm1-p5'],
      target: { type: 'into', chapterId: 'm1-c2', where: 'end' },
    })
    expect(result).toBe('committed')
    expect(store.practice?.phase).toBe('success')
  })

  it('练习二：先误越分隔页触发拦截，再合法同侧移动后判定成功', () => {
    startDrill('d2-cross-divider')
    expect(store.practice?.stepIndex).toBe(0)

    const blocked = commitMove({
      movedIds: ['m1-p2'],
      target: { type: 'gap', parentId: 'm1-c1', anchorId: 'm1-p3', where: 'before' },
    })
    expect(blocked).toBe('blocked')
    expect(store.practice?.blockedRuleId).toBe('rule-divider-m1-fd1')
    expect(store.practice?.stepIndex).toBe(2)
    // 选区保留
    expect(activeDoc().selection).toEqual(['m1-p2'])

    const legal = commitMove({
      movedIds: ['m1-p2'],
      target: { type: 'gap', parentId: 'm1-c1', anchorId: 'm1-p1', where: 'before' },
    })
    expect(legal).toBe('committed')
    expect(store.practice?.phase).toBe('success')
  })

  it('练习二：未触发拦截前的合法移动不会提前完成', () => {
    startDrill('d2-cross-divider')
    commitMove({
      movedIds: ['m1-p2'],
      target: { type: 'gap', parentId: 'm1-c1', anchorId: 'm1-p1', where: 'before' },
    })
    expect(store.practice?.phase).toBe('running')
  })
})

import { beforeEach, describe, expect, it } from 'vitest'
import {
  adoptProposal,
  cancelOverlapDialog,
  commitParagraphText,
  confirmOverlapDialog,
  findParagraph,
  openMarkDraft,
  proposalDiff,
  redo,
  remarkFromProblem,
  resetSample,
  state,
  submitMarkDraft,
  undo,
} from './store'

beforeEach(() => {
  resetSample()
})

describe('store 集成：示例数据', () => {
  it('载入三份稿件与预置标注、建议', () => {
    expect(state.docs).toHaveLength(3)
    const lele = findParagraph('p-cast-lele-cat')!.para
    expect(lele.annotations).toHaveLength(2)
    expect(lele.annotations.map((a) => a.reading)).toEqual(['Yuè', 'Lè'])
    expect(lele.proposals).toHaveLength(1)
    const combo = findParagraph('p-cast-chloe')!.para
    expect(combo.annotations.some((a) => a.cover.includes('é') || a.cover.includes('é'))).toBe(true)
  })
})

describe('store 集成：改稿跟位 + 历史', () => {
  it('前面插字后标注平移，撤销同时还原文字与位置，重做再前进', () => {
    const pid = 'p-a1-lindaiyu'
    expect(findParagraph(pid)!.para.annotations[0].start).toBe(0)
    commitParagraphText(pid, `她：${findParagraph(pid)!.para.text}`)
    const mapped = findParagraph(pid)!.para.annotations[0]
    expect(mapped.start).toBe(2)
    expect(mapped.end).toBe(5)
    expect(findParagraph(pid)!.para.text.startsWith('她：林黛玉')).toBe(true)

    undo()
    const restored = findParagraph(pid)!.para
    expect(restored.text.startsWith('林黛玉：这盏')).toBe(true)
    expect(restored.annotations[0].start).toBe(0)

    redo()
    expect(findParagraph(pid)!.para.annotations[0].start).toBe(2)
  })

  it('删除标注内的字 -> 标注收紧且问题入列', () => {
    const pid = 'p-cast-lindaiyu'
    commitParagraphText(pid, '林玉 —— 女主角，寄居荣国府的表小姐，诗社号「潇湘妃子」。')
    const para = findParagraph(pid)!.para
    expect(para.annotations[0].cover).toBe('林玉')
    const probs = state.problems.filter((p) => p.paragraphId === pid && p.status === 'open')
    expect(probs).toHaveLength(1)
    expect(probs[0].lostText).toBe('黛')
  })

  it('整段名字被换掉 -> 生成 orphan 与问题', () => {
    const pid = 'p-cast-lindaiyu'
    commitParagraphText(pid, '薛宝钗 —— 另一个人。')
    const para = findParagraph(pid)!.para
    expect(para.annotations).toHaveLength(0)
    expect(para.orphans).toHaveLength(1)
    expect(state.problems.some((p) => p.paragraphId === pid && p.lostText === '林黛玉')).toBe(true)
  })
})

describe('store 集成：重叠确认', () => {
  it('重叠时弹出影响框；确认后两条旧标注被新标法替换；撤销恢复', () => {
    const pid = 'p-cast-lele-cat'
    openMarkDraft({
      docId: 'doc-cast', paragraphId: pid, start: 0, end: 2, selected: '乐乐',
      left: 0, top: 0,
    })
    expect(submitMarkDraft('Lèle')).toBe(true)
    expect(state.overlapDialog).not.toBeNull()
    expect(state.overlapDialog!.impacts).toHaveLength(2)
    expect(state.markDraft).not.toBeNull() // 确认框打开时浮层保留

    confirmOverlapDialog()
    const after = findParagraph(pid)!.para
    expect(after.annotations).toHaveLength(1)
    expect(after.annotations[0].reading).toBe('Lèle')
    expect([after.annotations[0].start, after.annotations[0].end]).toEqual([0, 2])
    expect(state.overlapDialog).toBeNull()
    expect(state.markDraft).toBeNull()

    undo()
    const restored = findParagraph(pid)!.para
    expect(restored.annotations).toHaveLength(2)
    expect(restored.annotations.map((a) => a.reading)).toEqual(['Yuè', 'Lè'])
  })

  it('取消重叠确认：不写入新标注，浮层与输入保留', () => {
    const pid = 'p-cast-lele-cat'
    openMarkDraft({
      docId: 'doc-cast', paragraphId: pid, start: 0, end: 2, selected: '乐乐',
      left: 0, top: 0, prefillReading: 'Lèle',
    })
    submitMarkDraft('Lèle')
    cancelOverlapDialog()
    expect(state.overlapDialog).toBeNull()
    expect(state.markDraft).not.toBeNull()
    expect(findParagraph(pid)!.para.annotations).toHaveLength(2)
  })
})

describe('store 集成：同事建议', () => {
  it('差异能检出读音改分写；采用后替换整组标注；撤销还原', () => {
    const pid = 'p-a1-lindaiyu'
    const propId = findParagraph(pid)!.para.proposals[0].id
    const diff = proposalDiff(pid, propId)!
    expect(diff.some((c) => c.kind === 'changed' && c.newReading === 'Lín Dài Yù')).toBe(true)

    adoptProposal(pid, propId)
    const adopted = findParagraph(pid)!.para
    expect(adopted.annotations).toHaveLength(1)
    expect(adopted.annotations[0].reading).toBe('Lín Dài Yù')
    expect(adopted.adoptedProposalId).toBe(propId)

    undo()
    const restored = findParagraph(pid)!.para
    expect(restored.annotations[0].reading).toBe('Lín Dàiyù')
    expect(restored.adoptedProposalId).toBeNull()
  })

  it('文本改动后再采用建议：建议锚点同样跟位', () => {
    const pid = 'p-a1-lindaiyu'
    const propId = findParagraph(pid)!.para.proposals[0].id
    commitParagraphText(pid, '哎，' + findParagraph(pid)!.para.text)
    adoptProposal(pid, propId)
    const a = findParagraph(pid)!.para.annotations[0]
    expect(findParagraph(pid)!.para.text.slice(a.start, a.end)).toBe('林黛玉')
    expect(a.start).toBe(2)
  })

  it('问题列表「用原读音重标」：浮层预填读音，确认后关联问题被解决', () => {
    const pid = 'p-cast-lindaiyu'
    commitParagraphText(pid, '林玉 —— 女主角，寄居荣国府的表小姐，诗社号「潇湘妃子」。')
    const problem = state.problems.find((p) => p.paragraphId === pid && p.status === 'open')!
    expect(problem).toBeTruthy()
    remarkFromProblem(problem)
    expect(state.markDraft?.floating).toBe(true)
    expect(state.markDraft?.prefillReading).toBe('Lín Dàiyù')
    expect(state.markDraft?.problemId).toBe(problem.id)
    // hint 区间与幸存的「林玉」标注重叠 -> 走重叠确认
    submitMarkDraft('Lín Dàiyù')
    expect(state.overlapDialog).not.toBeNull()
    confirmOverlapDialog()
    const resolved = state.problems.find((p) => p.id === problem.id)!
    expect(resolved.status).toBe('resolved')
    expect(state.markDraft).toBeNull()
  })
})

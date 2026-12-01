import { beforeEach, describe, expect, it } from 'vitest'
import { store } from './review'

beforeEach(() => {
  store.resetRace('R1')
  store.resetRace('R2')
})

describe('预置确认与签名失效', () => {
  it('R1 的 1、4 道初始为已确认有效；R2 的 2、3 道已确认', () => {
    expect(store.laneConfirmState(store.sessions['R1'], 1).confirmed).toBe(true)
    expect(store.laneConfirmState(store.sessions['R1'], 4).confirmed).toBe(true)
    expect(store.laneConfirmState(store.sessions['R2'], 2).confirmed).toBe(true)
    expect(store.laneConfirmState(store.sessions['R2'], 3).confirmed).toBe(true)
    // 未确认泳道
    expect(store.laneConfirmState(store.sessions['R1'], 2).confirmed).toBe(false)
  })
})

describe('需求2/5：采用选择事务与单道撤回', () => {
  it('2道采用 RAW-A-009 后解析更新；撤回本道最近操作后恢复默认 RAW-A-008', () => {
    const s = store.sessions['R1']
    expect(store.resolution(s, 2).mapping['turn-1']).toBe('RAW-A-008')

    expect(store.chooseCandidate('R1', 2, 'turn-1', 'RAW-A-009')).toBe(true)
    expect(store.resolution(s, 2).mapping['turn-1']).toBe('RAW-A-009')
    expect(s.txns).toHaveLength(1)
    expect(s.txns[0].lanes).toEqual([2])

    store.undoLane('R1', 2)
    expect(s.txns[0].undone).toBe(true)
    expect(store.resolution(s, 2).mapping['turn-1']).toBe('RAW-A-008')
    expect(s.data.pins['2:turn-1']).toBeUndefined()
  })

  it('单道撤回只影响本道最近操作，不波及其他泳道', () => {
    const s = store.sessions['R1']
    store.chooseCandidate('R1', 2, 'turn-1', 'RAW-A-009')
    store.chooseCandidate('R1', 3, 'turn-1', 'RAW-A-010')
    expect(store.resolution(s, 3).mapping['finish']).toBe('RAW-A-016')

    store.undoLane('R1', 2)
    expect(store.resolution(s, 2).mapping['turn-1']).toBe('RAW-A-008')
    // 3道的选择与级联结果仍在
    expect(store.resolution(s, 3).mapping['turn-1']).toBe('RAW-A-010')
    expect(store.resolution(s, 3).mapping['finish']).toBe('RAW-A-016')
  })

  it('没有可撤回操作时给出提示且不报错', () => {
    expect(() => store.undoLane('R2', 4)).not.toThrow()
  })
})

describe('需求3：补登事务（原因+来源）与撤回', () => {
  it('非法补登不落库、不产生事务；合法补登后可撤回，补登记录与锚定一并移除', () => {
    const s = store.sessions['R2']
    const bad = store.addSupplement('R2', {
      lane: 1,
      checkpointId: 'finish',
      t: -0.2,
      reason: '测试非法',
      source: '计时员手记',
    })
    expect(bad.ok).toBe(false)
    expect(s.data.supplements).toHaveLength(0)
    expect(s.txns).toHaveLength(0)

    const ok = store.addSupplement('R2', {
      lane: 1,
      checkpointId: 'finish',
      t: 58.76,
      reason: '终点漏采，手记 58.760，视频核对一致',
      source: '视频回放',
    })
    expect(ok.ok).toBe(true)
    expect(s.data.supplements).toHaveLength(1)
    const supp = s.data.supplements[0]
    expect(supp.reason).toContain('漏采')
    expect(supp.source).toBe('视频回放')
    expect(store.resolution(s, 1).complete).toBe(true)
    expect(s.txns[0].kind).toBe('add')
    expect(s.txns[0].lanes).toEqual([1])

    // 补登后可以确认完赛
    expect(store.confirmLane('R2', 1)).toBe(true)
    expect(store.laneConfirmState(s, 1).confirmed).toBe(true)

    // 撤回最近一次（确认事务）→ 确认回到待复核
    store.undoLane('R2', 1)
    expect(store.laneConfirmState(s, 1).confirmed).toBe(false)

    // 再撤回补登事务 → 补登消失，终点重新缺失
    store.undoLane('R2', 1)
    expect(s.data.supplements).toHaveLength(0)
    expect(store.resolution(s, 1).complete).toBe(false)
  })
})

describe('需求4/5：跨泳道改派预览提交与两侧联动撤回', () => {
  it('改派 RAW-A-007 4→5：4道已确认成绩失效变待复核，5道补全；从5道撤回则两侧一起回滚', () => {
    const s = store.sessions['R1']
    expect(store.laneConfirmState(s, 4).confirmed).toBe(true)
    expect(store.laneConfirmState(s, 5).confirmed).toBe(false)

    // 预览数据
    const sim = store.simulateReassign('R1', 'RAW-A-007', 5)!
    expect(sim.fromLane).toBe(4)
    expect(sim.targetLane).toBe(5)
    expect(sim.afterFrom.mapping['turn-1']).toBe('RAW-A-011')
    expect(sim.afterTo.mapping['turn-1']).toBe('RAW-A-007')

    const result = store.reassignSignal('R1', 'RAW-A-007', 5)
    expect(result.ok).toBe(true)
    const txn = s.txns.find((t) => t.kind === 'reassign')!
    expect(txn.lanes).toEqual([4, 5])

    // 两侧结果都改变
    expect(store.resolution(s, 4).mapping['turn-1']).toBe('RAW-A-011')
    expect(store.resolution(s, 5).complete).toBe(true)
    // 4道预置确认签名不再匹配 → 回到待复核（stale）
    const st4 = store.laneConfirmState(s, 4)
    expect(st4.confirmed).toBe(false)
    expect(st4.stale).toBe(true)
    // 未受影响的 1 道仍有效
    expect(store.laneConfirmState(s, 1).confirmed).toBe(true)

    // 从目标泳道 5 撤回最近操作：跨道事务整体回滚两侧
    store.undoLane('R1', 5)
    expect(txn.undone).toBe(true)
    expect(s.data.laneOverrides['RAW-A-007']).toBeUndefined()
    expect(store.resolution(s, 4).mapping['turn-1']).toBe('RAW-A-007')
    expect(store.resolution(s, 5).complete).toBe(false)
    // 4道签名恢复 → 预置确认重新有效
    expect(store.laneConfirmState(s, 4).confirmed).toBe(true)
  })

  it('同一信号不能改派到当前有效泳道', () => {
    const r = store.reassignSignal('R1', 'RAW-A-002', 1)
    expect(r.ok).toBe(false)
  })

  it('操作记录里可直接撤回指定事务', () => {
    const s = store.sessions['R1']
    store.chooseCandidate('R1', 2, 'turn-1', 'RAW-A-009')
    const txn = s.txns[0]
    store.undoTxn(s, txn)
    expect(txn.undone).toBe(true)
    expect(store.resolution(s, 2).mapping['turn-1']).toBe('RAW-A-008')
  })
})

describe('重置', () => {
  it('resetRace 清空事务与决策并恢复预置确认', () => {
    const s = store.sessions['R2']
    store.addSupplement('R2', {
      lane: 1, checkpointId: 'finish', t: 58.76, reason: 'x', source: '计时员手记',
    })
    store.confirmLane('R2', 1)
    expect(s.txns.length).toBeGreaterThan(0)
    store.resetRace('R2')
    expect(s.txns).toHaveLength(0)
    expect(s.data.supplements).toHaveLength(0)
    expect(store.laneConfirmState(s, 2).confirmed).toBe(true)
    expect(store.laneConfirmState(s, 1).confirmed).toBe(false)
  })
})

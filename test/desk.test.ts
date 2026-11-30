import { describe, expect, it } from 'vitest'
import { createDesk, makeMemoryStorage, nameLineage } from '../src/state/desk'
import { INCOMING_VERSIONS, OUTGOING_VERSIONS } from '../src/data/fixtures'

function build(storage = makeMemoryStorage()) {
  return createDesk({
    versions: { outgoing: OUTGOING_VERSIONS, incoming: INCOMING_VERSIONS },
    storage,
    now: () => new Date('2026-12-01T19:00:00'),
  })
}

describe('确认、撤销、重做', () => {
  it('把接收方两条合并回交出方一条，并标出原始来源', () => {
    const desk = build()
    desk.toggleOutgoing('o-radio-01')
    desk.toggleIncoming('i-radio-a-01')
    desk.toggleIncoming('i-radio-b-01')

    expect(desk.canCommit()).toBe(true)
    const result = desk.commit()
    expect(result.ok).toBe(true)

    const rows = desk.mergedRows()
    expect(rows).toHaveLength(1)
    expect(rows[0].summary.sourceCodes).toEqual({ outgoing: 'J-03', incoming: ['J-04', 'J-05'] })
    expect(rows[0].summary.recipe).toBe('1 + 1 = 2')
    expect(rows[0].summary.uncoveredQty).toBe(0)
  })

  it('重名不同批次必须逐项确认后才能提交', () => {
    const desk = build()
    desk.toggleOutgoing('o-card-01')
    desk.toggleIncoming('i-card-a-01')
    desk.toggleIncoming('i-card-b-01')

    expect(desk.canCommit()).toBe(false)
    expect(desk.commit().ok).toBe(false)
    expect(desk.state.acknowledged).toHaveLength(0)

    const batchIssue = desk.validation().confirmNeeded.find((issue) => issue.code === 'batch-mismatch')
    expect(batchIssue?.subjectIds).toEqual(['i-card-b-01'])
    desk.acknowledge(`batch-mismatch:i-card-b-01`)

    expect(desk.canCommit()).toBe(true)
    expect(desk.commit().ok).toBe(true)
    expect(desk.mergedRows()[0].confirmation.batchAcknowledged).toBe(true)
    expect(desk.mergedRows()[0].summary.uncoveredQty).toBe(0)
  })

  it('未覆盖差额留在结果里待处理', () => {
    const desk = build()
    desk.toggleOutgoing('o-paper-01')
    desk.toggleIncoming('i-paper-a-01')
    desk.toggleIncoming('i-paper-b-01')
    expect(desk.commit().ok).toBe(true)

    const summary = desk.mergedRows()[0].summary
    expect(summary.coveredQty).toBe(4)
    expect(summary.uncoveredQty).toBe(1)
    expect(desk.pendingRows()).toHaveLength(1)
  })

  it('撤销后重做得到同一组，确认组 id 不变', () => {
    const desk = build()
    desk.toggleOutgoing('o-radio-01')
    desk.toggleIncoming('i-radio-a-01')
    desk.toggleIncoming('i-radio-b-01')
    desk.commit()
    const first = desk.mergedRows()[0].confirmation.id

    expect(desk.undo()).toBe(true)
    expect(desk.mergedRows()).toHaveLength(0)

    expect(desk.redo()).toBe(true)
    expect(desk.mergedRows()).toHaveLength(1)
    expect(desk.mergedRows()[0].confirmation.id).toBe(first)
  })

  it('多步撤销按顺序回退', () => {
    const desk = build()
    desk.toggleOutgoing('o-radio-01')
    desk.toggleIncoming('i-radio-a-01')
    desk.toggleIncoming('i-radio-b-01')
    desk.commit()
    desk.toggleOutgoing('o-paper-01')
    desk.toggleIncoming('i-paper-a-01')
    desk.toggleIncoming('i-paper-b-01')
    desk.commit()
    expect(desk.mergedRows()).toHaveLength(2)

    desk.undo()
    expect(desk.mergedRows()).toHaveLength(1)
    desk.undo()
    expect(desk.mergedRows()).toHaveLength(0)
    desk.redo()
    desk.redo()
    expect(desk.mergedRows()).toHaveLength(2)
  })

  it('已并入的来源不能再出现在另一组', () => {
    const desk = build()
    desk.toggleOutgoing('o-radio-01')
    desk.toggleIncoming('i-radio-a-01')
    desk.toggleIncoming('i-radio-b-01')
    desk.commit()

    desk.clearSelection()
    desk.toggleOutgoing('o-radio-01')
    desk.toggleIncoming('i-radio-a-01')
    const validation = desk.validation()
    expect(validation.canMerge).toBe(false)
    expect(validation.blockers.some((issue) => issue.code === 'source-used')).toBe(true)
    expect(validation.blockers.some((issue) => issue.code === 'duplicate-incoming')).toBe(true)
  })
})

describe('载入新版本与过期重审', () => {
  it('切换接收方新版本后，被改来源显示过期待重审', () => {
    const desk = build()
    desk.toggleOutgoing('o-paper-01')
    desk.toggleIncoming('i-paper-a-01')
    desk.toggleIncoming('i-paper-b-01')
    desk.commit()
    expect(desk.expiredConfirmations()).toHaveLength(0)

    desk.loadVersion('incoming', 'in-v2')
    const expired = desk.expiredConfirmations()
    expect(expired).toHaveLength(1)
    expect(expired[0].expiry?.kind).toBe('modified')
    const detail = expired[0].expiry?.details[0]
    expect(detail?.changes.some((change) => change.label === '数量')).toBe(true)
  })

  it('来源仍在时重审通过，恢复为有效并更新为当前版本', () => {
    const desk = build()
    desk.toggleOutgoing('o-radio-01')
    desk.toggleIncoming('i-radio-a-01')
    desk.toggleIncoming('i-radio-b-01')
    desk.commit()
    desk.loadVersion('outgoing', 'out-v4')
    expect(desk.expiredConfirmations()).toHaveLength(1)

    const id = desk.expiredConfirmations()[0].id
    desk.reviewConfirmation(id)
    expect(desk.expiredConfirmations()).toHaveLength(0)
    expect(desk.activeConfirmations()).toHaveLength(1)
    expect(desk.state.notice).toContain('重审通过')
    const row = desk.mergedRows()[0].summary
    expect(row.uncoveredQty).toBe(1)
  })

  it('来源被删时不能重审通过', () => {
    const desk = build()
    desk.toggleOutgoing('o-radio-01')
    desk.toggleIncoming('i-radio-a-01')
    desk.toggleIncoming('i-radio-b-01')
    desk.commit()
    desk.loadVersion('incoming', 'in-v2')
    const id = desk.expiredConfirmations()[0].id
    desk.reviewConfirmation(id)
    expect(desk.expiredConfirmations()).toHaveLength(1)
    expect(desk.state.notice).toContain('仍缺失')
  })

  it('载入新版本可以撤销', () => {
    const desk = build()
    desk.loadVersion('incoming', 'in-v2')
    expect(desk.state.incomingVersionId).toBe('in-v2')
    expect(desk.undo()).toBe(true)
    expect(desk.state.incomingVersionId).toBe('in-v1')
  })
})

describe('持久化与恢复', () => {
  it('刷新后带回来确认组与处理中状态', () => {
    const storage = makeMemoryStorage()
    const desk = build(storage)
    desk.toggleOutgoing('o-radio-01')
    desk.toggleIncoming('i-radio-a-01')
    desk.toggleIncoming('i-radio-b-01')
    desk.commit()

    expect(storage.read()).not.toBeNull()

    const revived = build(storage)
    expect(revived.state.restored).toBe(true)
    expect(revived.mergedRows()).toHaveLength(1)
    expect(revived.mergedRows()[0].confirmation.id).toBe(desk.mergedRows()[0].confirmation.id)
    // 撤销栈一并带回，可继续撤销刷新前的操作
    expect(revived.canUndo()).toBe(desk.canUndo())
  })

  it('刷新时若来源在更新版本里被改，恢复后即为过期', () => {
    const storage = makeMemoryStorage()
    const desk = build(storage)
    desk.toggleOutgoing('o-paper-01')
    desk.toggleIncoming('i-paper-a-01')
    desk.toggleIncoming('i-paper-b-01')
    desk.commit()
    desk.loadVersion('incoming', 'in-v2')

    const revived = build(storage)
    expect(revived.state.incomingVersionId).toBe('in-v2')
    expect(revived.expiredConfirmations()).toHaveLength(1)
    expect(revived.expiredConfirmations()[0].expiry?.kind).toBe('modified')
  })

  it('损坏的存档被丢弃，不会崩', () => {
    const storage = makeMemoryStorage('{not-json')
    const desk = build(storage)
    expect(desk.state.restored).toBe(false)
    expect(desk.mergedRows()).toHaveLength(0)
  })
})

describe('类别筛选与键盘光标', () => {
  it('筛选只改变可见列表，不改变选择', () => {
    const desk = build()
    desk.setFilter('keys')
    expect(desk.visibleRecords('outgoing').map((record) => record.code)).toEqual(['J-02'])
    expect(desk.visibleRecords('incoming').map((record) => record.code)).toEqual(['J-03'])
  })

  it('光标在筛选后的列表内移动并夹在边界', () => {
    const desk = build()
    desk.setFilter('equipment')
    expect(desk.state.cursor.outgoing).toBe('o-radio-01')
    desk.moveCursor('outgoing', 1)
    expect(desk.state.cursor.outgoing).toBe('o-radio-01')
    desk.moveCursor('outgoing', -1)
    expect(desk.state.cursor.outgoing).toBe('o-radio-01')
  })

  it('光标移动可以跨类别筛选后落到第一条', () => {
    const desk = build()
    desk.setFilter('access')
    expect(desk.state.cursor.outgoing).toBe('o-card-01')
    desk.moveCursor('outgoing', 1)
    expect(desk.state.cursor.outgoing).toBe('o-park-01')
  })
})

describe('同名来龙去脉', () => {
  it('按版本列出同名记录，并标出数量与行号变化', () => {
    const lineage = nameLineage(
      { outgoing: OUTGOING_VERSIONS, incoming: INCOMING_VERSIONS },
      { outgoing: 'out-v4', incoming: 'in-v2' },
      '对讲机',
    )
    expect(lineage.map((row) => row.versionId)).toContain('out-v4')
    expect(lineage.find((row) => row.versionId === 'out-v1')?.isCurrent).toBe(false)
    expect(lineage.find((row) => row.versionId === 'out-v4')?.isCurrent).toBe(true)
    const changedQty = lineage.find((row) => row.versionId === 'out-v4' && row.side === 'outgoing')
    expect(changedQty?.changes.qty).toEqual({ from: 2, to: 3 })
    const renumber = lineage.find((row) => row.versionId === 'out-v2' && row.side === 'outgoing')
    expect(renumber?.changes.code).toEqual({ from: 'J-03', to: 'J-02' })
  })

  it('被撤下的来源在后续版本中各补一行「已撤下」', () => {
    const lineage = nameLineage(
      { outgoing: OUTGOING_VERSIONS, incoming: INCOMING_VERSIONS },
      { outgoing: 'out-v1', incoming: 'in-v2' },
      '对讲机',
    )
    const vanished = lineage.filter((row) => row.deletedInVersion)
    expect(vanished.length).toBeGreaterThanOrEqual(1)
    expect(vanished.some((row) => row.versionId === 'in-v2')).toBe(true)
  })
})

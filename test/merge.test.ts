import { describe, expect, it } from 'vitest'
import {
  batchMismatches,
  isPartialNameMatch,
  summarizeQuantity,
  validateMerge,
  buildMergedSummary,
  confirmationId,
} from '../src/domain/merge'
import { reconcileConfirmations, sourceStatusText } from '../src/domain/confirmation'
import { makeSnapshots } from '../src/domain/merge'
import type { Confirmation, HandoverRecord, ListVersion } from '../src/domain/types'

function rec(partial: Partial<HandoverRecord> & Pick<HandoverRecord, 'id' | 'code' | 'name' | 'batch' | 'qty'>): HandoverRecord {
  return {
    category: 'equipment',
    unit: '台',
    location: '中控台',
    condition: '可用',
    note: '',
    ...partial,
  }
}

function version(id: string, records: HandoverRecord[], side: ListVersion['side'] = 'incoming'): ListVersion {
  return {
    id,
    side,
    label: id,
    shortLabel: id,
    revisedAt: '2026-12-01T18:00:00',
    operator: '测试',
    summary: '',
    records,
  }
}

const radioOut = rec({ id: 'o-radio', code: 'J-03', name: '对讲机', batch: 'EQ-07', qty: 2 })
const radioA = rec({ id: 'i-a', code: 'J-04', name: '对讲机', batch: 'EQ-07', qty: 1 })
const radioB = rec({ id: 'i-b', code: 'J-05', name: '对讲机', batch: 'EQ-07', qty: 1 })

describe('数量合并计算', () => {
  it('两条接收合并回交出的一条，合计与交出数量一致', () => {
    const summary = summarizeQuantity(radioOut, [radioA, radioB])
    expect(summary.incomingQty).toBe(2)
    expect(summary.coverage).toBe('exact')
    expect(summary.uncoveredQty).toBe(0)
  })

  it('未覆盖的差额单独保留，供后续处理', () => {
    const paperOut = rec({ id: 'o-paper', code: 'J-04', name: 'A4 复印纸', batch: 'P-0811', qty: 5, unit: '包' })
    const paperA = rec({ id: 'i-p1', code: 'J-06', name: 'A4 复印纸', batch: 'P-0811', qty: 3, unit: '包' })
    const paperB = rec({ id: 'i-p2', code: 'J-07', name: 'A4 复印纸', batch: 'P-0811', qty: 1, unit: '包' })
    const summary = summarizeQuantity(paperOut, [paperA, paperB])
    expect(summary.incomingQty).toBe(4)
    expect(summary.coverage).toBe('short')
    expect(summary.uncoveredQty).toBe(1)
  })

  it('单位不一致时判为不可合并', () => {
    const wrongUnit = rec({ id: 'i-x', code: 'J-2', name: '对讲机', batch: 'EQ-07', qty: 2, unit: '套' })
    const result = validateMerge(radioOut, [wrongUnit])
    expect(result.canMerge).toBe(false)
    expect(result.quantities.sameUnit).toBe(false)
    expect(result.blockers.some((issue) => issue.code === 'unit-mismatch')).toBe(true)
  })
})

describe('同名不同批次', () => {
  const cardOut = rec({ id: 'o-card', code: 'J-01', name: '临时门禁卡', batch: '2026-11-A', qty: 4, unit: '张', category: 'access' })
  const cardA = rec({ id: 'i-ca', code: 'J-01', name: '临时门禁卡', batch: '2026-11-A', qty: 2, unit: '张', category: 'access' })
  const cardB = rec({ id: 'i-cb', code: 'J-02', name: '临时门禁卡', batch: '2026-11-B', qty: 2, unit: '张', category: 'access' })

  it('识别出批次不一致的那一条', () => {
    const mismatched = batchMismatches(cardOut, [cardA, cardB])
    expect(mismatched.map((record) => record.id)).toEqual(['i-cb'])
  })

  it('可由使用者逐条确认，未确认前不可提交', () => {
    const result = validateMerge(cardOut, [cardA, cardB])
    expect(result.canMerge).toBe(true)
    expect(result.requiresAcknowledgment).toBe(true)
    const batchIssue = result.confirmNeeded.find((issue) => issue.code === 'batch-mismatch')
    expect(batchIssue?.subjectIds).toEqual(['i-cb'])
  })

  it('批次一致时不要求确认', () => {
    const result = validateMerge(cardOut, [cardA])
    expect(result.requiresAcknowledgment).toBe(false)
  })
})

describe('部分匹配', () => {
  it('名称仅部分相符时要求人工确认而非直接阻断', () => {
    const out = rec({ id: 'o-key', code: 'J-02', name: '配电间钥匙', batch: 'K-12', qty: 1, unit: '串', category: 'keys' })
    const inc = rec({ id: 'i-key', code: 'J-03', name: '配电间钥匙（备用）', batch: 'K-12', qty: 1, unit: '串', category: 'keys' })
    expect(isPartialNameMatch(out, inc)).toBe(true)
    const result = validateMerge(out, [inc])
    expect(result.canMerge).toBe(true)
    expect(result.confirmNeeded.some((issue) => issue.code === 'name-mismatch')).toBe(true)
  })

  it('名称完全无关则阻断', () => {
    const out = rec({ id: 'o-1', code: 'J-1', name: '对讲机', batch: 'EQ', qty: 1 })
    const inc = rec({ id: 'i-1', code: 'J-2', name: '雨伞', batch: 'L', qty: 1 })
    const result = validateMerge(out, [inc])
    expect(result.canMerge).toBe(false)
    expect(result.blockers.some((issue) => issue.code === 'name-mismatch')).toBe(true)
  })
})

describe('确认组 id 与重做一致', () => {
  it('同样来源派生出同一个 id', () => {
    const a = confirmationId(radioOut, [radioA, radioB])
    const b = confirmationId(radioOut, [radioB, radioA])
    expect(a).toBe(b)
  })

  it('来源被另一组占用时阻断', () => {
    const result = validateMerge(radioOut, [radioA], { usedIncomingIds: new Set(['i-a']) })
    expect(result.canMerge).toBe(false)
    expect(result.blockers.some((issue) => issue.code === 'duplicate-incoming')).toBe(true)
  })
})

describe('版本切换后的过期判定', () => {
  const outV1 = version('out-v1', [radioOut], 'outgoing')
  const inV1 = version('in-v1', [radioA, radioB])
  const inV2 = version('in-v2', [{ ...radioA, code: 'J-03' }, { ...radioB, code: 'J-04', note: '复核后找回' }])

  function confirmationAtV1(): Confirmation {
    const snapshots = makeSnapshots(radioOut, [radioA, radioB])
    return {
      id: confirmationId(radioOut, [radioA, radioB]),
      outgoing: snapshots.outgoing,
      incoming: snapshots.incoming,
      batchAcknowledged: false,
      acknowledgedIssues: [],
      createdAt: '2026-12-01T18:10:00',
      confirmedWith: { outgoingVersionId: 'out-v1', incomingVersionId: 'in-v1' },
      status: 'active',
      expiry: null,
      remaps: [],
    }
  }

  it('来源未变时保留确认', () => {
    const [kept] = reconcileConfirmations([confirmationAtV1()], { outgoing: outV1, incoming: inV1 })
    expect(kept.status).toBe('active')
    expect(kept.expiry).toBeNull()
  })

  it('来源字段被改时显示过期待重审，并说明改了哪些字段', () => {
    const [expired] = reconcileConfirmations([confirmationAtV1()], { outgoing: outV1, incoming: inV2 })
    expect(expired.status).toBe('expired')
    expect(expired.expiry?.kind).toBe('modified')
    expect(sourceStatusText(expired)).toContain('过期待重审')
    expect(sourceStatusText(expired)).toContain('字段被改')
    const details = expired.expiry?.details ?? []
    expect(details.some((detail) => detail.side === 'incoming' && detail.code === 'J-04')).toBe(true)
  })

  it('来源被删时标记为删除并要求重审', () => {
    const inV3 = version('in-v3', [radioA])
    const [expired] = reconcileConfirmations([confirmationAtV1()], { outgoing: outV1, incoming: inV3 })
    expect(expired.status).toBe('expired')
    expect(expired.expiry?.kind).toBe('deleted')
    expect(sourceStatusText(expired)).toContain('来源被删')
  })

  it('行号重排但内容一致时保留确认并记录重映射', () => {
    const inV4 = version('in-v4', [{ ...radioA, code: 'J-08' }, { ...radioB, code: 'J-09' }])
    const [kept] = reconcileConfirmations([confirmationAtV1()], { outgoing: outV1, incoming: inV4 })
    expect(kept.status).toBe('active')
    expect(kept.remaps.map((remap) => remap.toCode)).toEqual(['J-08', 'J-09'])
  })

  it('合并摘要包含原始两侧来源码与计算过程', () => {
    const summary = buildMergedSummary(confirmationAtV1())
    expect(summary.recipe).toBe('1 + 1 = 2')
    expect(summary.sourceCodes).toEqual({ outgoing: 'J-03', incoming: ['J-04', 'J-05'] })
    expect(summary.status).toBe('exact')
  })
})

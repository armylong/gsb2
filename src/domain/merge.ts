import type {
  Confirmation,
  Coverage,
  HandoverRecord,
  MergeIssue,
  MergeValidation,
  QuantitySummary,
  Side,
  SourceSnapshot,
} from './types'

export type { MergeValidation, QuantitySummary, MergeIssue } from './types'
import { fingerprintRecord, normalizeName, sideLabel } from './record'
import { deepClone } from './clone'

/** 已经并入其它合并组的来源不再重复并入。 */
export interface MergeContext {
  usedIncomingIds?: ReadonlySet<string>
  usedOutgoingIds?: ReadonlySet<string>
}

const EMPTY_RECORD: HandoverRecord = {
  id: '',
  code: '',
  category: 'task',
  name: '',
  batch: '',
  qty: 0,
  unit: '',
  location: '',
  condition: '',
  note: '',
}

export function summarizeQuantity(
  outgoing: HandoverRecord,
  incoming: readonly HandoverRecord[],
): QuantitySummary {
  const incomingQty = incoming.reduce((sum, record) => sum + Number(record.qty), 0)
  const sameUnit = incoming.every((record) => record.unit === outgoing.unit)
  const difference = outgoing.qty - incomingQty
  const coverage: Coverage = difference > 0 ? 'short' : difference < 0 ? 'over' : 'exact'
  return {
    outgoingQty: outgoing.qty,
    incomingQty,
    difference,
    uncoveredQty: Math.max(difference, 0),
    overQty: Math.max(-difference, 0),
    coverage,
    sameUnit,
    unit: outgoing.unit,
  }
}

/** 同名但批次不同：必须由使用者逐项确认。 */
export function batchMismatches(
  outgoing: HandoverRecord,
  incoming: readonly HandoverRecord[],
): HandoverRecord[] {
  return incoming.filter((record) => normalizeName(outgoing.batch) !== normalizeName(record.batch))
}

/**
 * 部分匹配：名称不完全相同，但一方包含另一方。
 * 例：交出「配电间钥匙」，接收「配电间钥匙（备用）」。
 */
export function isPartialNameMatch(outgoing: HandoverRecord, incoming: HandoverRecord): boolean {
  const a = normalizeName(outgoing.name)
  const b = normalizeName(incoming.name)
  if (a === b) return false
  if (a.length === 0 || b.length === 0) return false
  return b.includes(a) || a.includes(b)
}

function issue(code: MergeIssue['code'], level: MergeIssue['level'], message: string, subjectIds: string[] = []): MergeIssue {
  return { code, level, message, subjectIds }
}

/**
 * 校验一组待确认的合并。
 *
 * 阻断项：来源为空 / 已被占用 / 名称无关 / 类别不符 / 单位不符。
 * 需确认项：名称仅部分相符、同名不同批次、接收数量超出交出数量。
 * 数量缺口只提示，不阻断：未覆盖差额在合并结果中留待处理。
 */
export function validateMerge(
  outgoing: HandoverRecord | null,
  incoming: readonly HandoverRecord[],
  context: MergeContext = {},
): MergeValidation {
  const issues: MergeIssue[] = []
  const liveIncoming = incoming.filter(Boolean)
  const base = outgoing ?? EMPTY_RECORD
  const quantities = summarizeQuantity(base, liveIncoming)

  if (!outgoing) {
    issues.push(issue('missing-outgoing', 'block', '请先在交出方选择一条清单记录'))
  }
  if (liveIncoming.length === 0) {
    issues.push(issue('missing-incoming', 'block', '请至少选择一条接收方记录'))
  }

  const usedIncoming = context.usedIncomingIds ?? new Set<string>()
  const usedOutgoing = context.usedOutgoingIds ?? new Set<string>()
  const duplicatedIncoming = liveIncoming.filter((record) => usedIncoming.has(record.id))
  if (duplicatedIncoming.length > 0) {
    issues.push(
      issue(
        'duplicate-incoming',
        'block',
        `接收记录 ${duplicatedIncoming.map((record) => record.code).join('、')} 已并入其它合并组，请先撤销那一组`,
        duplicatedIncoming.map((record) => record.id),
      ),
    )
  }
  if (outgoing && usedOutgoing.has(outgoing.id)) {
    issues.push(issue('source-used', 'block', `交出记录 ${outgoing.code} 已并入其它合并组`, [outgoing.id]))
  }

  if (outgoing && liveIncoming.length > 0) {
    const relatedNames = liveIncoming.filter(
      (record) =>
        normalizeName(record.name) === normalizeName(outgoing.name) ||
        isPartialNameMatch(outgoing, record),
    )
    const unrelated = liveIncoming.filter((record) => !relatedNames.includes(record))

    if (unrelated.length > 0) {
      issues.push(
        issue(
          'name-mismatch',
          'block',
          `名称不符：${unrelated
            .map((record) => `${record.code}「${record.name}」与「${outgoing.name}」不是同一物品`)
            .join('；')}`,
          unrelated.map((record) => record.id),
        ),
      )
    }

    const partial = relatedNames.filter(
      (record) => normalizeName(record.name) !== normalizeName(outgoing.name),
    )
    if (partial.length > 0) {
      issues.push(
        issue(
          'name-mismatch',
          'confirm',
          `名称仅部分相符：${partial
            .map((record) => `接收 ${record.code}「${record.name}」↔ 交出「${outgoing.name}」`)
            .join('；')}，请人工核对`,
          partial.map((record) => record.id),
        ),
      )
    }

    const categoryMismatch = liveIncoming.filter((record) => record.category !== outgoing.category)
    if (categoryMismatch.length > 0) {
      issues.push(
        issue(
          'category-mismatch',
          'block',
          `类别不符：${categoryMismatch
            .map((record) => `${record.code} 属于${sideLabel('incoming')}的其它类别`)
            .join('、')}`,
          categoryMismatch.map((record) => record.id),
        ),
      )
    }

    const unitMismatch = liveIncoming.filter((record) => record.unit !== outgoing.unit)
    if (unitMismatch.length > 0) {
      issues.push(
        issue(
          'unit-mismatch',
          'block',
          `单位不符：交出方记为「${outgoing.unit}」，接收方 ${unitMismatch
            .map((record) => `${record.code} 记为「${record.unit}」`)
            .join('、')}`,
          unitMismatch.map((record) => record.id),
        ),
      )
    }

    const mismatchedBatch = batchMismatches(outgoing, liveIncoming)
    if (mismatchedBatch.length > 0) {
      issues.push(
        issue(
          'batch-mismatch',
          'confirm',
          `同名不同批次：交出批次「${outgoing.batch}」，接收 ${mismatchedBatch
            .map((record) => `${record.code}「${record.batch}」`)
            .join('、')}，请核对是否为同一批实物`,
          mismatchedBatch.map((record) => record.id),
        ),
      )
    }

    if (quantities.coverage === 'over') {
      issues.push(
        issue(
          'quantity-over',
          'confirm',
          `接收合计 ${quantities.incomingQty} ${quantities.unit} 超出交出数量 ${quantities.outgoingQty} ${quantities.unit}，超出 ${quantities.overQty} ${quantities.unit}`,
          liveIncoming.map((record) => record.id),
        ),
      )
    }
  }

  const blockers = issues.filter((entry) => entry.level === 'block')
  const confirmNeeded = issues.filter((entry) => entry.level === 'confirm')

  return {
    outgoing,
    incoming: liveIncoming,
    issues,
    blockers,
    confirmNeeded,
    requiresAcknowledgment: confirmNeeded.length > 0,
    canMerge:
      Boolean(outgoing) &&
      liveIncoming.length > 0 &&
      blockers.length === 0 &&
      quantities.sameUnit,
    quantities,
  }
}

export interface MergedSummary {
  name: string
  category: HandoverRecord['category']
  batch: string
  outgoingQty: number
  coveredQty: number
  uncoveredQty: number
  overQty: number
  recipe: string
  status: Coverage
  unit: string
  location: string
  sourceCodes: { outgoing: string; incoming: string[] }
  batchAcknowledged: boolean
}

export function buildMergedSummary(confirmation: Confirmation): MergedSummary {
  const out = confirmation.outgoing.record
  const total = confirmation.incoming.reduce((sum, source) => sum + Number(source.record.qty), 0)
  const difference = out.qty - total
  return {
    name: out.name,
    category: out.category,
    batch: out.batch,
    outgoingQty: out.qty,
    coveredQty: total,
    uncoveredQty: Math.max(difference, 0),
    overQty: Math.max(-difference, 0),
    recipe: `${confirmation.incoming.map((source) => source.record.qty).join(' + ')} = ${total}`,
    status: difference > 0 ? 'short' : difference < 0 ? 'over' : 'exact',
    unit: out.unit,
    location: out.location,
    sourceCodes: {
      outgoing: out.code,
      incoming: confirmation.incoming.map((source) => source.record.code),
    },
    batchAcknowledged: confirmation.batchAcknowledged,
  }
}

/** 组 id 由来源稳定派生：同样来源重做仍得到同一组。 */
export function confirmationId(
  outgoing: HandoverRecord,
  incoming: readonly HandoverRecord[],
): string {
  const incomingKey = incoming
    .map((record) => record.id)
    .sort()
    .join('+')
  return `handover::${outgoing.id}::${incomingKey}`
}

export function makeSnapshots(
  outgoing: HandoverRecord,
  incoming: readonly HandoverRecord[],
): { outgoing: SourceSnapshot; incoming: SourceSnapshot[] } {
  return {
    outgoing: {
      side: 'outgoing',
      record: deepClone(outgoing),
      fingerprint: fingerprintRecord(outgoing),
    },
    incoming: incoming.map((record) => ({
      side: 'incoming' as Side,
      record: deepClone(record),
      fingerprint: fingerprintRecord(record),
    })),
  }
}

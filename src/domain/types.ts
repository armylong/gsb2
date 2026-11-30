export type Side = 'outgoing' | 'incoming'

export type CategoryId = 'access' | 'keys' | 'equipment' | 'document' | 'supply' | 'task'

export type CategoryFilter = CategoryId | 'all'

export interface CategoryMeta {
  id: CategoryId
  label: string
  short: string
}

export const CATEGORIES: readonly CategoryMeta[] = [
  { id: 'access', label: '门禁卡证', short: '门禁' },
  { id: 'keys', label: '钥匙', short: '钥匙' },
  { id: 'equipment', label: '设备', short: '设备' },
  { id: 'document', label: '登记资料', short: '资料' },
  { id: 'supply', label: '耗材备品', short: '备品' },
  { id: 'task', label: '交接待办', short: '待办' },
]

export function categoryTitle(id: CategoryId): string {
  return CATEGORIES.find((category) => category.id === id)?.label ?? id
}

export function categoryShort(id: CategoryId): string {
  return CATEGORIES.find((category) => category.id === id)?.short ?? id
}

export interface HandoverRecord {
  id: string
  /** 清单上的固定行号，用于口头核对与追溯。 */
  code: string
  category: CategoryId
  name: string
  batch: string
  qty: number
  unit: string
  location: string
  condition: string
  note: string
}

export interface ListVersion {
  id: string
  side: Side
  label: string
  shortLabel: string
  revisedAt: string
  operator: string
  summary: string
  records: HandoverRecord[]
}

export type FieldKey =
  | 'name'
  | 'category'
  | 'batch'
  | 'qty'
  | 'unit'
  | 'location'
  | 'condition'
  | 'note'

export interface FieldDef {
  key: FieldKey
  label: string
  emphasis: boolean
}

export const FIELD_DEFS: readonly FieldDef[] = [
  { key: 'name', label: '名称', emphasis: true },
  { key: 'category', label: '类别', emphasis: false },
  { key: 'batch', label: '批次', emphasis: true },
  { key: 'qty', label: '数量', emphasis: true },
  { key: 'unit', label: '单位', emphasis: false },
  { key: 'location', label: '存放位置', emphasis: false },
  { key: 'condition', label: '状态', emphasis: true },
  { key: 'note', label: '备注', emphasis: true },
]

export type Coverage = 'exact' | 'short' | 'over'

export interface QuantitySummary {
  outgoingQty: number
  incomingQty: number
  /** 交出数量减去接收数量；正数为未覆盖，负数为接收超出。 */
  difference: number
  uncoveredQty: number
  overQty: number
  coverage: Coverage
  sameUnit: boolean
  unit: string
}

export type IssueCode =
  | 'missing-outgoing'
  | 'missing-incoming'
  | 'source-used'
  | 'name-mismatch'
  | 'category-mismatch'
  | 'unit-mismatch'
  | 'batch-mismatch'
  | 'quantity-over'
  | 'duplicate-incoming'

export interface MergeIssue {
  code: IssueCode
  level: 'block' | 'confirm'
  message: string
  /** 该提示所涉及的具体来源记录 id，便于按项确认。 */
  subjectIds: string[]
}

export interface MergeValidation {
  outgoing: HandoverRecord | null
  incoming: HandoverRecord[]
  issues: MergeIssue[]
  blockers: MergeIssue[]
  confirmNeeded: MergeIssue[]
  requiresAcknowledgment: boolean
  canMerge: boolean
  quantities: QuantitySummary
}

export interface SourceSnapshot {
  side: Side
  record: HandoverRecord
  fingerprint: string
}

export interface ExpiryDetail {
  kind: 'modified' | 'deleted'
  side: Side
  code: string
  name: string
  changes: { label: string; before: string; after: string }[]
}

export interface RemapDetail {
  side: Side
  fromCode: string
  toCode: string
}

export interface ExpiryInfo {
  kind: 'modified' | 'deleted'
  details: ExpiryDetail[]
}

export type ConfirmationStatus = 'active' | 'expired'

export interface Confirmation {
  /** 基于来源稳定派生，撤销后重做仍是同一组。 */
  id: string
  outgoing: SourceSnapshot
  incoming: SourceSnapshot[]
  batchAcknowledged: boolean
  acknowledgedIssues: IssueCode[]
  createdAt: string
  confirmedWith: { outgoingVersionId: string; incomingVersionId: string }
  status: ConfirmationStatus
  expiry: ExpiryInfo | null
  remaps: RemapDetail[]
}

export interface WorkSnapshot {
  outgoingVersionId: string
  incomingVersionId: string
  confirmations: Confirmation[]
}

export interface PersistedUiState {
  activeSide: Side
  filter: CategoryFilter
  outgoingCursorId: string | null
  incomingCursorId: string | null
  selectedOutgoingId: string | null
  selectedIncomingIds: string[]
  acknowledged: string[]
  traceRecordId: string | null
}

export interface PersistedDeskState {
  schemaVersion: 1
  work: WorkSnapshot
  past: WorkSnapshot[]
  future: WorkSnapshot[]
  ui: PersistedUiState
  savedAt: string
}

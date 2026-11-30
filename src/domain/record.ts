import type { FieldKey, HandoverRecord, ListVersion, Side } from './types'
import { FIELD_DEFS, categoryTitle } from './types'

const FINGERPRINT_FIELDS: readonly FieldKey[] = [
  'name',
  'category',
  'batch',
  'qty',
  'unit',
  'location',
  'condition',
  'note',
]

/** 名称比较时忽略首尾及重复空白，其余字符须完全一致。 */
export function normalizeName(name: string): string {
  return name.replace(/\s+/g, ' ').trim()
}

export function fieldValue(record: HandoverRecord, key: FieldKey): string {
  switch (key) {
    case 'qty':
      return String(record.qty)
    case 'category':
      return categoryTitle(record.category)
    default:
      return record[key]
  }
}

/** 展示用的字段值（数量带上单位）。 */
export function displayField(record: HandoverRecord, key: FieldKey): string {
  if (key === 'qty') {
    return `${record.qty} ${record.unit}`.trim()
  }
  return fieldValue(record, key)
}

/**
 * 内容指纹，用于判断来源是否被改动。
 * 不含 id / code：代码重排不算改内容，改代码另行提示。
 */
export function fingerprintRecord(record: HandoverRecord): string {
  return JSON.stringify(
    FINGERPRINT_FIELDS.map((key) => (key === 'qty' ? Number(record.qty) : String(record[key]).trim())),
  )
}

/** 字段差异；compareAgainst 的第 n 列对应一条接收记录。 */
export function diffRecords(
  outgoing: HandoverRecord,
  incoming: readonly HandoverRecord[],
): { key: FieldKey; label: string; outgoing: string; incoming: string[]; differs: boolean }[] {
  return FIELD_DEFS.map((field) => {
    const outValue = displayField(outgoing, field.key)
    const inValues = incoming.map((record) => displayField(record, field.key))
    return {
      key: field.key,
      label: field.label,
      outgoing: outValue,
      incoming: inValues,
      differs: inValues.some((value) => value !== outValue),
    }
  })
}

export function changedFields(
  before: HandoverRecord,
  after: HandoverRecord,
): { key: FieldKey; label: string; before: string; after: string }[] {
  return FIELD_DEFS.filter((field) => displayField(before, field.key) !== displayField(after, field.key)).map(
    (field) => ({
      key: field.key,
      label: field.label,
      before: displayField(before, field.key),
      after: displayField(after, field.key),
    }),
  )
}

export function findRecord(version: ListVersion, recordId: string): HandoverRecord | undefined {
  return version.records.find((record) => record.id === recordId)
}

export function recordsOf(version: ListVersion, category: string): HandoverRecord[] {
  if (category === 'all') return version.records
  return version.records.filter((record) => record.category === category)
}

export function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function sideLabel(side: Side): string {
  return side === 'outgoing' ? '交出方' : '接收方'
}

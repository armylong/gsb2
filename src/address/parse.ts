import type { RegionFormat } from './types'

export interface ParsedLine {
  raw: string
  /** 自动判定出的字段键；歧义或多余时为 null，留待人工选择 */
  fieldKey: string | null
  /** 该行的候选字段（供人工判断时下拉选择） */
  candidates: string[]
  status: 'auto' | 'ambiguous' | 'extra'
}

const HOUSE_RE = /(号|栋|室|单元|号楼|No\.?|#)/i
const STREET_RE = /(路|街|巷|道|大街|Avenue|Ave\.?|Street|St\.?|Road|Rd\.?|Lane|Ln\.?)$/i

/**
 * 把按行抄来的地址逐行分配到当前格式的字段。
 * 能唯一确定的直接分配；一行像多个字段的标为歧义、
 * 没有剩余字段可放的标为多余，都先留下供人判断。
 */
export function parsePasted(text: string, format: RegionFormat): ParsedLine[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  const used = new Set<string>()
  const result: ParsedLine[] = []

  for (const raw of lines) {
    // 1. 带校验规则的字段（邮码、区段码等短编号）最容易唯一确定
    const patternField = format.fields.find(
      (f) => f.pattern && !used.has(f.key) && f.pattern.test(raw),
    )
    if (patternField) {
      used.add(patternField.key)
      result.push({ raw, fieldKey: patternField.key, candidates: [patternField.key], status: 'auto' })
      continue
    }

    const isHouse = HOUSE_RE.test(raw)
    const isStreet = STREET_RE.test(raw)

    // 2. 门牌 / 街道特征
    if (isHouse && !isStreet && !used.has('house')) {
      used.add('house')
      result.push({ raw, fieldKey: 'house', candidates: ['house'], status: 'auto' })
      continue
    }
    if (isStreet && !isHouse && !used.has('street')) {
      used.add('street')
      result.push({ raw, fieldKey: 'street', candidates: ['street'], status: 'auto' })
      continue
    }
    if (isHouse && isStreet) {
      // 一行里既有街道又有门牌（如「悬索巷 9 号」），交给人判断
      result.push({ raw, fieldKey: null, candidates: ['street', 'house'], status: 'ambiguous' })
      continue
    }

    // 3. 纯文字短行：优先当作收件人
    if (!used.has('recipient') && !/\d/.test(raw)) {
      used.add('recipient')
      result.push({ raw, fieldKey: 'recipient', candidates: ['recipient'], status: 'auto' })
      continue
    }

    // 4. 剩下的纯文字行：在其余无特征字段（岛区/城镇/分区等）里列为歧义，没有就是多余
    const remaining = format.fields
      .filter((f) => !used.has(f.key) && !f.pattern && !f.shared)
      .map((f) => f.key)
    if (remaining.length === 1) {
      used.add(remaining[0])
      result.push({ raw, fieldKey: remaining[0], candidates: remaining, status: 'auto' })
    } else if (remaining.length > 1) {
      result.push({ raw, fieldKey: null, candidates: remaining, status: 'ambiguous' })
    } else {
      result.push({ raw, fieldKey: null, candidates: [], status: 'extra' })
    }
  }

  return result
}

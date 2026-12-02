import {
  PURPOSE_LABEL,
  PURPOSE_RANK,
  type ConditionSet,
  type Issue,
  type Material,
  type Purpose,
  type Usage,
} from './types'

/** 检查一次引用在某个用途、某套条件下是否合规 */
export function checkUsage(usage: Usage, set: ConditionSet, purpose: Purpose): Issue[] {
  const issues: Issue[] = []
  if (usage.cropped && !set.allowCrop) {
    issues.push({
      usageId: usage.id,
      kind: 'crop',
      message: `这次引用裁切了图片，但「${set.source}」不允许裁切`,
    })
  }
  if (PURPOSE_RANK[purpose] > PURPOSE_RANK[set.maxScope]) {
    issues.push({
      usageId: usage.id,
      kind: 'scope',
      message: `小报用于「${PURPOSE_LABEL[purpose]}」，超出「${set.source}」允许的范围（最多到「${PURPOSE_LABEL[set.maxScope]}」）`,
    })
  }
  if (set.requireAttribution && !usage.attribution.trim()) {
    issues.push({
      usageId: usage.id,
      kind: 'attribution',
      message: `「${set.source}」要求注明出处，这次引用还没填署名`,
    })
  }
  return issues
}

export interface UsageReport {
  usage: Usage
  material: Material
  set: ConditionSet
  issues: Issue[]
}

/** 逐条核对整份小报 */
export function checkAll(
  usages: Usage[],
  materials: Material[],
  chosenSet: Record<string, string>,
  purpose: Purpose,
): UsageReport[] {
  return usages.flatMap((usage) => {
    const material = materials.find((m) => m.id === usage.materialId)
    if (!material) return []
    const set =
      material.sets.find((s) => s.id === chosenSet[material.id]) ?? material.sets[0]
    return [{ usage, material, set, issues: checkUsage(usage, set, purpose) }]
  })
}

export interface CreditLine {
  key: string
  text: string
  /** 缺资料（该填署名没填） */
  missing: boolean
  usageIds: string[]
}

/** 生成预览里的出处栏：同来源且允许合并的并成一行，否则单独列 */
export function buildCreditLines(reports: UsageReport[]): CreditLine[] {
  const merged = new Map<string, { credit: string; titles: string[]; usageIds: string[] }>()
  const lines: CreditLine[] = []

  const flushMerged = () => {
    for (const [key, g] of merged) {
      lines.push({
        key,
        text: `${g.titles.map((t) => `《${t}》`).join('')} 来源：${g.credit}`,
        missing: false,
        usageIds: g.usageIds,
      })
    }
    merged.clear()
  }

  for (const { usage, material, set } of reports) {
    const credit = usage.attribution.trim()
    if (!credit) {
      if (set.requireAttribution) {
        lines.push({
          key: `missing-${usage.id}`,
          text: `⚠ 缺资料：「${material.title}」（${usage.slot}）需要注明「${set.source}」`,
          missing: true,
          usageIds: [usage.id],
        })
      }
      continue
    }
    if (set.allowMergedCredit) {
      const key = `merged-${credit}`
      const g = merged.get(key) ?? { credit, titles: [], usageIds: [] }
      g.titles.push(material.title)
      g.usageIds.push(usage.id)
      merged.set(key, g)
    } else {
      flushMerged()
      lines.push({
        key: `single-${usage.id}`,
        text: `《${material.title}》（${usage.slot}）来源：${credit}（需单独列出）`,
        missing: false,
        usageIds: [usage.id],
      })
    }
  }
  flushMerged()
  return lines
}

/** 导出 Markdown 自查清单 */
export function buildChecklist(
  reports: UsageReport[],
  creditLines: CreditLine[],
  purpose: Purpose,
): string {
  const unresolved = reports.flatMap((r) => r.issues)
  const lines: string[] = [
    `# 小报素材自查清单（课堂练习·假规则）`,
    ``,
    `- 用途：${PURPOSE_LABEL[purpose]}`,
    `- 引用次数：${reports.length}`,
    `- 未解决问题：${unresolved.length} 条`,
    ``,
    `## 逐条核对`,
  ]
  for (const { usage, material, set, issues } of reports) {
    lines.push(``)
    lines.push(`### ${usage.slot}：《${material.title}》`)
    lines.push(`- 选择的条件套：${set.source}`)
    lines.push(`- 裁切：${usage.cropped ? '是' : '否'}；署名：${usage.attribution.trim() || '（未填）'}`)
    if (issues.length === 0) {
      lines.push(`- 结果：✅ 全部满足`)
    } else {
      for (const i of issues) lines.push(`- 未解决：❌ ${i.message}`)
    }
  }
  lines.push(``, `## 出处栏（预览）`)
  for (const c of creditLines) lines.push(`- ${c.text}`)
  if (unresolved.length > 0) {
    lines.push(``, `## 未解决的点`)
    for (const i of unresolved) {
      const r = reports.find((r) => r.usage.id === i.usageId)!
      lines.push(`- [${r.usage.slot}《${r.material.title}》] ${i.message}`)
    }
  } else {
    lines.push(``, `## 结论`, `整份小报在当前用途下已齐 ✅`)
  }
  return lines.join('\n')
}

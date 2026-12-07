import { tokenize, describeToken } from './tokenizer'
import { compareItems } from './comparators'
import { modeName, sortItems } from './sort'
import { checkRelations } from './relations'
import { COUNTEREXAMPLE_ITEMS } from './seed'
import type { Item, PinnedVersion, PriorityRule, Relation, TiePolicy } from './types'

export interface ExportInput {
  version: PinnedVersion
  currentItems: Item[]
  rules: PriorityRule[]
  tiePolicy: TiePolicy
  relations: Relation[]
}

/** 生成含最终次序与依据的 Markdown 样稿, 末尾自带双规则反例 */
export function buildMarkdown(input: ExportInput): string {
  const { version, currentItems, rules, tiePolicy } = input
  const itemById = new Map(currentItems.map((it) => [it.id, it]))
  const lines: string[] = []

  lines.push(`# 编号排序校验样稿 —— ${version.name}`)
  lines.push('')
  lines.push(`- 固定时间: ${version.createdAt}`)
  lines.push(`- 比较方式: ${modeName(version.mode)}`)
  lines.push(`- 等值策略: ${version.tiePolicy === 'stable' ? '保持原录入顺序' : '继续比较后续片段'}`)
  if (version.note) lines.push(`- 备注: ${version.note}`)
  lines.push('')

  lines.push('## 一、最终次序与依据')
  lines.push('')
  lines.push('| 位次 | 编号 | 短标签 | 依据 |')
  lines.push('| --- | --- | --- | --- |')
  version.order.forEach((id, i) => {
    const snap = version.snapshot[id]
    const cur = itemById.get(id)
    const code = cur?.code ?? snap.code
    const label = cur?.label ?? snap.label
    const rename = cur && (cur.code !== snap.code || cur.label !== snap.label) ? '（已更名，按条目身份对应）' : ''
    const removed = cur ? '' : '（该条目已删除，保留快照位次）'
    const reason = rowReason(i, id, version, currentItems, rules, tiePolicy)
    lines.push(`| ${i + 1} | ${code} | ${label}${rename}${removed} | ${reason} |`)
  })
  lines.push('')

  lines.push('## 二、生效的优先词规则')
  lines.push('')
  if (version.rules.length === 0) {
    lines.push('（无自定义规则）')
  } else {
    lines.push('| 次序 | 匹配方式 | 匹配字面 | 优先级别 |')
    lines.push('| --- | --- | --- | --- |')
    version.rules.forEach((r, i) => {
      lines.push(`| ${i + 1} | ${kindName(r.kind)} | ${r.pattern || '—'} | ${r.rank} |`)
    })
  }
  lines.push('')

  lines.push('## 三、人工先后关系与矛盾检查')
  lines.push('')
  if (version.relations.length === 0) {
    lines.push('（未录入关系）')
  } else {
    const check = checkRelations(version.relations, currentItems, version.order)
    version.relations.forEach((r) => {
      const ok = check.satisfied[r.id]
      lines.push(`- 「${r.beforeCode}」应先于「${r.afterCode}」: ${ok ? '已满足' : '未满足/无法解析'}`)
    })
    lines.push('')
    if (check.hasCycle) {
      lines.push(`- ⚠️ 发现互相矛盾, 最短一圈: ${check.shortestCycle.join(' → ')} → 回到 ${check.shortestCycle[0]}`)
    } else {
      lines.push('- 未发现矛盾环')
    }
  }
  lines.push('')

  lines.push('## 四、内置反例: 两种规则各有一个"第一名"')
  lines.push('')
  const lit = sortItems(COUNTEREXAMPLE_ITEMS, 'literal', rules, tiePolicy)
  const num = sortItems(COUNTEREXAMPLE_ITEMS, 'numeric', rules, tiePolicy)
  lines.push(`- 字面比较首位: **${lit.ranked[0].code}**（中间空格代码点 0x20 小于数字, 故带空格的编号最靠前）`)
  lines.push(`- 数字片段比较首位: **${num.ranked[0].code}**（跳过中间空格、按数字数值, 1 最小）`)
  lines.push('')
  lines.push('| 编号 | 字面对应位次 | 数字片段位次 |')
  lines.push('| --- | --- | --- |')
  const litPos = new Map(lit.ranked.map((r) => [r.code, r.position + 1]))
  const numPos = new Map(num.ranked.map((r) => [r.code, r.position + 1]))
  for (const it of COUNTEREXAMPLE_ITEMS) {
    lines.push(`| ${it.code} | ${litPos.get(it.code)} | ${numPos.get(it.code)} |`)
  }
  lines.push('')
  lines.push(`> 生成时间: ${new Date().toLocaleString('zh-CN', { hour12: false })}`)
  return lines.join('\n')
}

function rowReason(
  index: number,
  id: string,
  version: PinnedVersion,
  currentItems: Item[],
  rules: PriorityRule[],
  tiePolicy: TiePolicy
): string {
  const cur = currentItems.find((it) => it.id === id)
  if (!cur) return '条目已删除, 依据来自固定版本快照'
  if (index === 0) return '该次序下的首位条目'
  const prevId = version.order[index - 1]
  const prev = currentItems.find((it) => it.id === prevId)
  const prevSnap = version.snapshot[prevId]
  const prevItem: Item = prev ?? {
    id: prevId,
    code: prevSnap.code,
    label: prevSnap.label,
    entryIndex: prevSnap.entryIndex
  }
  const outcome = compareItems(
    prevItem,
    cur,
    tokenize(prevItem.code),
    tokenize(cur.code),
    version.mode,
    rules.length ? rules : version.rules,
    tiePolicy
  )
  return `紧随「${prevItem.code}」: ${outcome.reason || '等值, 录入顺序兜底'}`
}

function kindName(kind: PriorityRule['kind']): string {
  switch (kind) {
    case 'prefix':
      return '前缀'
    case 'suffix':
      return '后缀'
    case 'exact':
      return '精确相等'
    case 'missing-number':
      return '缺号条目'
  }
}

export function describeForExport(code: string): string {
  return tokenize(code).map(describeToken).join(' | ')
}

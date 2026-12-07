import type {
  CartLine,
  Plan,
  Product,
  Rule,
  RuleEval,
  UnitLine,
} from './types'

export function fmt(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  return `${sign}¥${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

/** 把清单展开成单件, 顺序即小票行顺序 + 行内第几件, 这也是尾数归位的固定顺序 */
export function expandUnits(lines: CartLine[], products: Product[]): UnitLine[] {
  const byId = new Map(products.map((p) => [p.id, p]))
  const units: UnitLine[] = []
  lines.forEach((line, lineIndex) => {
    const p = byId.get(line.productId)
    if (!p) return
    for (let i = 1; i <= line.qty; i++) {
      units.push({
        key: `${lineIndex}-${i}`,
        lineIndex,
        unitIndex: i,
        productId: p.id,
        name: p.name,
        category: p.category,
        groupId: p.groupId,
        amountCents: p.priceCents,
      })
    }
  })
  return units
}

export function subtotalOf(units: UnitLine[]): number {
  return units.reduce((s, u) => s + u.amountCents, 0)
}

/** 求值单条规则: 是否达标、差多少、覆盖哪些单件 */
export function evalRule(rule: Rule, units: UnitLine[], subtotalCents: number): RuleEval {
  let participantKeys: string[] = []
  let eligible = false
  let reason = ''
  let progress = ''

  if (rule.type === 'group-buy') {
    const inGroup = units.filter((u) => u.groupId === rule.productGroupId)
    participantKeys = inGroup.map((u) => u.key)
    const need = rule.minQty ?? 0
    eligible = inGroup.length >= need
    progress = `${rule.productGroupId === 'paper' ? '纸品' : rule.productGroupId === 'stationery' ? '文具' : '杂货'}组 ${inGroup.length}/${need} 件`
    if (!eligible) reason = `未达到门槛: 该组需满 ${need} 件, 当前 ${inGroup.length} 件, 还差 ${need - inGroup.length} 件`
  } else if (rule.type === 'order-threshold') {
    participantKeys = units.map((u) => u.key)
    const need = rule.thresholdCents ?? 0
    eligible = subtotalCents >= need
    progress = `整单 ${fmt(subtotalCents)}/${fmt(need)}`
    if (!eligible) reason = `未达到门槛: 整单需满 ${fmt(need)}, 当前 ${fmt(subtotalCents)}, 还差 ${fmt(need - subtotalCents)}`
  } else {
    const inCat = units.filter((u) => u.category === rule.category)
    participantKeys = inCat.map((u) => u.key)
    const catTotal = inCat.reduce((s, u) => s + u.amountCents, 0)
    const need = rule.thresholdCents ?? 0
    eligible = catTotal >= need
    progress = `${rule.category}类 ${fmt(catTotal)}/${fmt(need)}`
    if (!eligible)
      reason = `未达到门槛: ${rule.category}类需满 ${fmt(need)}, 当前 ${fmt(catTotal)}, 还差 ${fmt(need - catTotal)}`
  }
  return { rule, eligible, reason, progress, participantKeys }
}

export function evalAllRules(rules: Rule[], units: UnitLine[], subtotalCents: number): RuleEval[] {
  const sorted = [...rules].sort((a, b) => a.order - b.order)
  return sorted.map((r) => evalRule(r, units, subtotalCents))
}

function idsLess(a: string[], b: string[], orderOf: Map<string, number>): boolean {
  const sa = a.map((id) => orderOf.get(id) ?? 0).sort((x, y) => x - y)
  const sb = b.map((id) => orderOf.get(id) ?? 0).sort((x, y) => x - y)
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    if (sa[i] !== sb[i]) return sa[i] < sb[i]
  }
  return sa.length < sb.length
}

/**
 * 在所有「达标且互不冲突」的规则组合里找实付最低的。
 * 实付相同按规则的指定顺序取字典序最小的一组, 保证结果稳定。
 * mustInclude 非空时, 只考虑包含该规则的组合 (用于解释"为什么这张券没用上")。
 */
export function findBestPlan(
  evals: RuleEval[],
  subtotalCents: number,
  mustInclude?: string,
): Plan | null {
  const eligible = evals.filter((e) => e.eligible)
  const orderOf = new Map(evals.map((e) => [e.rule.id, e.rule.order]))
  const n = eligible.length
  let best: Plan | null = null
  for (let mask = 0; mask < 1 << n; mask++) {
    const ids: string[] = []
    const groups = new Set<string>()
    let ok = true
    let discount = 0
    for (let i = 0; i < n; i++) {
      if (!((mask >> i) & 1)) continue
      const r = eligible[i].rule
      if (groups.has(r.mutexGroup)) {
        ok = false
        break
      }
      groups.add(r.mutexGroup)
      ids.push(r.id)
      discount += r.offCents
    }
    if (!ok) continue
    if (mustInclude && !ids.includes(mustInclude)) continue
    discount = Math.min(discount, subtotalCents)
    const plan: Plan = { ruleIds: ids, discountCents: discount, payCents: subtotalCents - discount }
    if (
      !best ||
      plan.payCents < best.payCents ||
      (plan.payCents === best.payCents && idsLess(plan.ruleIds, best.ruleIds, orderOf))
    ) {
      best = plan
    }
  }
  return best
}

/** 解释某条规则为什么没出现在最优方案里 */
export function explainNotUsed(
  ev: RuleEval,
  best: Plan,
  evals: RuleEval[],
  subtotalCents: number,
): string {
  if (best.ruleIds.includes(ev.rule.id)) return ''
  if (!ev.eligible) return ev.reason
  const withThis = findBestPlan(evals, subtotalCents, ev.rule.id)
  const chosen = evals.find(
    (e) => best.ruleIds.includes(e.rule.id) && e.rule.mutexGroup === ev.rule.mutexGroup,
  )
  const cmp = withThis
    ? withThis.payCents > best.payCents
      ? `若用上它, 最优实付 ${fmt(withThis.payCents)}, 比当前方案 ${fmt(best.payCents)} 贵 ${fmt(withThis.payCents - best.payCents)}`
      : `若用上它实付也是 ${fmt(withThis?.payCents ?? 0)}, 与当前方案相同, 按指定顺序保留了序号更靠前的组合`
    : '没有包含它的可行组合'
  if (chosen) {
    return `与已生效的「${chosen.rule.name}」同属互斥组「${ev.rule.mutexGroup}」, 同一张单只能用一条; ${cmp}`
  }
  return `可以叠加, 但${cmp}`
}

/**
 * 把整单优惠分摊到每个单件。
 * - 只有参与了已生效规则的单件参与分摊, 其余单件 alloc = 0
 * - 按单件金额比例分, 分不平的尾数按 units 数组顺序 (小票行顺序 + 行内第几件) 每件补 1 分
 * - 任何单件分摊不超过自身金额, 即单件实付不会为负
 */
export function allocateDiscount(
  units: UnitLine[],
  participating: Set<string>,
  discountCents: number,
): Record<string, number> {
  const alloc: Record<string, number> = {}
  for (const u of units) alloc[u.key] = 0
  const parts = units.filter((u) => participating.has(u.key))
  const totalWeight = parts.reduce((s, u) => s + u.amountCents, 0)
  if (parts.length === 0 || totalWeight <= 0 || discountCents <= 0) return alloc

  const D = Math.min(discountCents, totalWeight)
  let assigned = 0
  for (const u of parts) {
    const share = Math.floor((D * u.amountCents) / totalWeight)
    alloc[u.key] = share
    assigned += share
  }
  // 尾数归位: 按固定顺序每件补 1 分, 直到分完
  let rem = D - assigned
  for (const u of parts) {
    if (rem <= 0) break
    alloc[u.key] += 1
    rem -= 1
  }
  // 兜底: 分摊不得超过单件金额, 超出部分按同一顺序让给还有空间的单件
  let excess = 0
  for (const u of parts) {
    if (alloc[u.key] > u.amountCents) {
      excess += alloc[u.key] - u.amountCents
      alloc[u.key] = u.amountCents
    }
  }
  while (excess > 0) {
    let moved = false
    for (const u of parts) {
      if (excess <= 0) break
      if (alloc[u.key] < u.amountCents) {
        alloc[u.key] += 1
        excess -= 1
        moved = true
      }
    }
    if (!moved) break
  }
  return alloc
}

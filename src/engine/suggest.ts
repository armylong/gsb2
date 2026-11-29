import type { BirdRecord, Exercise, PairAssessment, Reason, SuggestedGroup } from '../types'
import { pairKey, fmtTime } from '../types'

function travelBetween(ex: Exercise, za: string, zb: string): number {
  if (za === zb) return 0
  return ex.travelMin[pairKey(za, zb)] ?? 60 // 未知航线按 60 分钟保守处理
}

/**
 * 评估一对记录是否可能为同一群，并给出逐条理由。
 * 硬排除（不兼容）：
 *  - 时段重叠却分处不同片区；
 *  - 先后两段之间的间隔 < 片区间最短飞行用时。
 * 相似性加分：共同标记、数量范围重叠、同片区、飞行时间可行。
 */
export function assessPair(ex: Exercise, a: BirdRecord, b: BirdRecord): PairAssessment {
  const reasons: Reason[] = []
  let compatible = true
  let score = 0

  const zoneA = ex.zones.find((z) => z.id === a.zoneId)!
  const zoneB = ex.zones.find((z) => z.id === b.zoneId)!
  const need = travelBetween(ex, a.zoneId, b.zoneId)

  // --- 时间/空间可行性 ---
  const overlap = Math.min(a.endMin, b.endMin) - Math.max(a.startMin, b.startMin)
  if (a.zoneId !== b.zoneId && overlap > 0) {
    compatible = false
    reasons.push({
      kind: 'against',
      text: `时段重叠 ${overlap} 分钟（${fmtTime(Math.max(a.startMin, b.startMin))}–${fmtTime(Math.min(a.endMin, b.endMin))}），却分处「${zoneA.name}」与「${zoneB.name}」，同一群鸟不可能同时出现在两片区域`,
    })
  } else if (a.zoneId !== b.zoneId) {
    const [first, second] = a.endMin <= b.startMin ? [a, b] : [b, a]
    const gap = second.startMin - first.endMin
    if (gap >= need) {
      score += 1
      reasons.push({
        kind: 'for',
        text: `${first.id} 结束于 ${fmtTime(first.endMin)}，${second.id} 开始于 ${fmtTime(second.startMin)}，间隔 ${gap} 分钟 ≥ 最短飞行 ${need} 分钟，飞行衔接可行`,
      })
    } else {
      compatible = false
      reasons.push({
        kind: 'against',
        text: `两记录间隔仅 ${gap} 分钟，少于「${zoneA.name}」↔「${zoneB.name}」最短飞行 ${need} 分钟，来不及转场`,
      })
    }
  } else {
    score += 1
    reasons.push({ kind: 'for', text: `同片区「${zoneA.name}」，无需转场` })
  }

  // --- 标记 ---
  const shared = a.marks.filter((m) => b.marks.includes(m))
  for (const m of shared) {
    score += 2
    reasons.push({ kind: 'for', text: `共同可辨识标记：「${m}」` })
  }
  if (shared.length === 0) {
    reasons.push({ kind: 'against', text: '没有共同的可辨识标记' })
  }

  // --- 数量范围（保留范围，只看是否相交） ---
  const lo = Math.max(a.countMin, b.countMin)
  const hi = Math.min(a.countMax, b.countMax)
  if (lo <= hi) {
    score += 1
    reasons.push({
      kind: 'for',
      text: `估算范围相交：${a.countMin}–${a.countMax} 与 ${b.countMin}–${b.countMax} 的交集为 ${lo}–${hi} 只`,
    })
  } else {
    reasons.push({
      kind: 'against',
      text: `估算范围不相交（${a.countMin}–${a.countMax} 与 ${b.countMin}–${b.countMax}），若为同一群需解释计数差异`,
    })
  }

  return { aId: a.id, bId: b.id, key: pairKey(a.id, b.id), compatible, score, reasons }
}

/** 候选对：物理兼容且相似度达到阈值 */
export function candidatePairs(ex: Exercise, records: BirdRecord[]): PairAssessment[] {
  const out: PairAssessment[] = []
  for (let i = 0; i < records.length; i++) {
    for (let j = i + 1; j < records.length; j++) {
      const p = assessPair(ex, records[i], records[j])
      if (p.compatible && p.score >= 3) out.push(p)
    }
  }
  return out.sort((x, y) => y.score - x.score)
}

/**
 * 由候选对构造候选组：只把"两两都兼容且互为候选"的记录放进同一组（极大团）。
 * 因此 A~B、B~C 而 A✗C 时会得到 {A,B} 与 {B,C} 两个组，而不会把三条并成一群。
 */
export function suggestGroups(ex: Exercise, records: BirdRecord[]): SuggestedGroup[] {
  const pairs = candidatePairs(ex, records)
  const ok = new Map<string, PairAssessment>()
  for (const p of pairs) ok.set(p.key, p)

  const ids = records.map((r) => r.id)
  const cliques: string[][] = []

  // Bron–Kerbosch（数据量极小，直接递归即可）
  function bk(r: string[], p: string[], x: string[]) {
    if (p.length === 0 && x.length === 0) {
      if (r.length >= 2) cliques.push([...r])
      return
    }
    for (const v of [...p]) {
      const nb = (arr: string[]) => arr.filter((w) => ok.has(pairKey(v, w)))
      bk([...r, v], nb(p), nb(x))
      p = p.filter((w) => w !== v)
      x.push(v)
    }
  }
  bk([], [...ids], [])

  // 去掉被更大团完全包含的小团
  const maximal = cliques.filter(
    (c) => !cliques.some((o) => o !== c && c.every((id) => o.includes(id))),
  )

  const groups: SuggestedGroup[] = maximal.map((memberIds, i) => {
    const sorted = [...memberIds].sort()
    const inner: PairAssessment[] = []
    for (let x = 0; x < sorted.length; x++)
      for (let y = x + 1; y < sorted.length; y++) {
        const p = ok.get(pairKey(sorted[x], sorted[y]))
        if (p) inner.push(p)
      }
    return { id: `S${i + 1}`, recordIds: sorted, pairs: inner, sharedWith: [] }
  })

  // 标注共享记录的候选组（互斥提示）
  for (let i = 0; i < groups.length; i++)
    for (let j = i + 1; j < groups.length; j++)
      if (groups[i].recordIds.some((id) => groups[j].recordIds.includes(id))) {
        groups[i].sharedWith.push(groups[j].id)
        groups[j].sharedWith.push(groups[i].id)
      }

  return groups
}

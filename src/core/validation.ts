// 记号几何与引用校验。
// 任何 error 级问题都会阻止重新展开，store 保留上一次有效展开供比对；
// 每条 Issue 都带 markId，UI 可定位到具体记号行并在谱面高亮。

import type { Issue, Mark, Measure } from './types'

export const MARK_PALETTE = [
  '#b45309', // 琥珀
  '#1d4ed8', // 蓝
  '#0f766e', // 青
  '#be123c', // 玫红
  '#6d28d9', // 紫
  '#15803d', // 绿
  '#0e7490', // 天蓝
  '#a16207', // 赭
]

export function markColor(marks: Mark[], markId: string): string {
  const i = marks.findIndex((m) => m.id === markId)
  return MARK_PALETTE[((i % MARK_PALETTE.length) + MARK_PALETTE.length) % MARK_PALETTE.length]
}

interface Span {
  mark: Mark
  lo: number
  hi: number
}

function hasMissingTarget(mark: Mark, order: Map<string, number>): boolean {
  const ids =
    mark.kind === 'repeat'
      ? [mark.startId, mark.endId]
      : [mark.startId, mark.firstStartId, mark.firstEndId, mark.secondStartId, mark.secondEndId]
  return ids.some((id) => !order.has(id))
}

export function validateScore(measures: Measure[], marks: Mark[]): Issue[] {
  const issues: Issue[] = []
  const order = new Map<string, number>()
  measures.forEach((m, i) => order.set(m.id, i))
  const labelOf = (id: string): string =>
    measures.find((m) => m.id === id)?.label ?? '已删除'
  let seq = 0
  const add = (issue: Omit<Issue, 'key'>): void => {
    issues.push({ key: `${issue.markId ?? 'global'}-${issue.code}-${seq++}`, ...issue })
  }

  // —— 1. 逐记号：目标存在性 + 首尾顺序 + 两房紧邻 + 共同段非空 ——
  for (const mark of marks) {
    const name = mark.name || '未命名记号'
    const refs: Array<{ role: string; id: string }> =
      mark.kind === 'repeat'
        ? [
            { role: '反复起点', id: mark.startId },
            { role: '反复终点', id: mark.endId },
          ]
        : [
            { role: '反复起点', id: mark.startId },
            { role: '第一房起点', id: mark.firstStartId },
            { role: '第一房结尾', id: mark.firstEndId },
            { role: '第二房起点', id: mark.secondStartId },
            { role: '第二房结尾', id: mark.secondEndId },
          ]

    const missing = refs.filter((r) => !order.has(r.id))
    if (missing.length > 0) {
      add({
        severity: 'error',
        markId: mark.id,
        markName: name,
        code: 'missing-target',
        message: `记号「${name}」的${missing
          .map((r) => `${r.role}（原编号 ${labelOf(r.id)}）`)
          .join('、')}目标小节已被删除，请在记号行重新选择。`,
      })
      continue // 该记号无法做几何检查
    }

    if (mark.kind === 'repeat') {
      const s = order.get(mark.startId)!
      const e = order.get(mark.endId)!
      if (s > e) {
        add({
          severity: 'error',
          markId: mark.id,
          markName: name,
          code: 'order-cross',
          message: `记号「${name}」首尾交叉：反复起点是第 ${labelOf(mark.startId)} 小节（当前第 ${s + 1} 个位置），终点是第 ${labelOf(mark.endId)} 小节（当前第 ${e + 1} 个位置），起点排在了终点后面。`,
        })
      }
      continue
    }

    const s = order.get(mark.startId)!
    const a = order.get(mark.firstStartId)!
    const b = order.get(mark.firstEndId)!
    const c = order.get(mark.secondStartId)!
    const d = order.get(mark.secondEndId)!

    if (!(s <= a && a <= b)) {
      add({
        severity: 'error',
        markId: mark.id,
        markName: name,
        code: 'order-cross',
        message: `记号「${name}」的第一房首尾顺序不对：反复起点第 ${labelOf(mark.startId)} 小节 → 第一房第 ${labelOf(mark.firstStartId)}–${labelOf(mark.firstEndId)} 小节，必须按谱面顺序排列。`,
      })
    }
    if (!(b < c)) {
      add({
        severity: 'error',
        markId: mark.id,
        markName: name,
        code: 'order-cross',
        message: `记号「${name}」的两房首尾交叉：第一房结尾是第 ${labelOf(mark.firstEndId)} 小节，第二房起点是第 ${labelOf(mark.secondStartId)} 小节，第二房必须排在第一房之后。`,
      })
    }
    if (!(c <= d)) {
      add({
        severity: 'error',
        markId: mark.id,
        markName: name,
        code: 'order-cross',
        message: `记号「${name}」第二房首尾交叉：起点第 ${labelOf(mark.secondStartId)} 小节排在结尾第 ${labelOf(mark.secondEndId)} 小节之后。`,
      })
    }
    if (s === a) {
      add({
        severity: 'error',
        markId: mark.id,
        markName: name,
        code: 'empty-body',
        message: `记号「${name}」的反复起点与第一房起点同为第 ${labelOf(mark.startId)} 小节，共同段为空：第二遍将无段可顺读，请把反复起点移到第一房之前的小节。`,
      })
    }
    if (c !== b + 1) {
      add({
        severity: 'error',
        markId: mark.id,
        markName: name,
        code: 'ending-gap',
        message: `记号「${name}」的两个结尾没有紧邻：第一房结束于第 ${labelOf(mark.firstEndId)} 小节，第二房开始于第 ${labelOf(mark.secondStartId)} 小节，中间隔着 ${c - b - 1} 个小节。按反复记号排版，第二房应紧跟第一房。`,
      })
    }
  }

  // —— 2. 所有结尾区间两两重叠检查（跨记号也要报，指出双方） ——
  interface EndingSpan {
    markId: string
    markName: string
    which: '第一房' | '第二房'
    lo: number
    hi: number
    range: string
  }
  const endings: EndingSpan[] = []
  for (const mark of marks) {
    if (mark.kind !== 'volta' || hasMissingTarget(mark, order)) continue
    endings.push({
      markId: mark.id,
      markName: mark.name,
      which: '第一房',
      lo: order.get(mark.firstStartId)!,
      hi: order.get(mark.firstEndId)!,
      range: `第 ${labelOf(mark.firstStartId)}–${labelOf(mark.firstEndId)} 小节`,
    })
    endings.push({
      markId: mark.id,
      markName: mark.name,
      which: '第二房',
      lo: order.get(mark.secondStartId)!,
      hi: order.get(mark.secondEndId)!,
      range: `第 ${labelOf(mark.secondStartId)}–${labelOf(mark.secondEndId)} 小节`,
    })
  }
  for (let i = 0; i < endings.length; i++) {
    for (let j = i + 1; j < endings.length; j++) {
      const x = endings[i]
      const y = endings[j]
      if (Math.max(x.lo, y.lo) <= Math.min(x.hi, y.hi)) {
        add({
          severity: 'error',
          markId: x.markId,
          markName: x.markName,
          code: 'ending-overlap',
          message: `结尾范围重叠：记号「${x.markName}」的${x.which}（${x.range}）与记号「${y.markName}」的${y.which}（${y.range}）占了同一些小节，请错开或删除其中一个记号。`,
        })
      }
    }
  }

  // —— 3. 记号整体管辖区间：只能互不相交，或严格包含（嵌套） ——
  const spans: Span[] = []
  for (const mark of marks) {
    if (hasMissingTarget(mark, order)) continue
    const lo = order.get(mark.startId)!
    const hi =
      mark.kind === 'repeat' ? order.get(mark.endId)! : order.get(mark.secondEndId)!
    if (lo <= hi) spans.push({ mark, lo, hi })
  }

  for (let i = 0; i < spans.length; i++) {
    for (let j = i + 1; j < spans.length; j++) {
      const A = spans[i]
      const B = spans[j]
      const overlap = Math.max(A.lo, B.lo) <= Math.min(A.hi, B.hi)
      if (!overlap) continue

      if (A.lo === B.lo) {
        add({
          severity: 'error',
          markId: A.mark.id,
          markName: A.mark.name,
          code: 'duplicate-start',
          message: `记号「${A.mark.name}」与「${B.mark.name}」的起点是同一个小节（第 ${labelOf(A.mark.startId)} 小节），两个记号不能从同一处开始。`,
        })
        continue
      }

      const aContainsB = A.lo < B.lo && B.hi <= A.hi
      const bContainsA = B.lo < A.lo && A.hi <= B.hi
      if (!aContainsB && !bContainsA) {
        add({
          severity: 'error',
          markId: A.mark.id,
          markName: A.mark.name,
          code: 'interval-overlap',
          message: `记号「${A.mark.name}」与「${B.mark.name}」的管辖区间首尾交叉重叠：两个记号只能完全分开，或一个完整包在另一个里面（内层反复）。`,
        })
        continue
      }

      // 合法嵌套：内层记号必须完整落在外层 volta 的某一个播放段内，
      // 不能横跨共同段与房 / 横跨两房。
      const outer = aContainsB ? A : B
      const inner = aContainsB ? B : A
      if (outer.mark.kind === 'volta') {
        const v = outer.mark
        const regions = [
          {
            name: '共同段',
            lo: order.get(v.startId)!,
            hi: order.get(v.firstStartId)! - 1,
          },
          {
            name: '第一房',
            lo: order.get(v.firstStartId)!,
            hi: order.get(v.firstEndId)!,
          },
          {
            name: '第二房',
            lo: order.get(v.secondStartId)!,
            hi: order.get(v.secondEndId)!,
          },
        ]
        const insideOne = regions.some(
          (r) => inner.lo >= r.lo && inner.hi <= r.hi && r.lo <= r.hi,
        )
        if (!insideOne) {
          add({
            severity: 'error',
            markId: inner.mark.id,
            markName: inner.mark.name,
            code: 'nesting-conflict',
            message: `内层记号「${inner.mark.name}」跨出了外层换结尾记号「${outer.mark.name}」的单个段落：它必须完整放在共同段、第一房或第二房之一里面，不能跨过换房分界。`,
          })
        }
      }
    }
  }

  return issues
}

export function hasBlockingErrors(issues: Issue[]): boolean {
  return issues.some((i) => i.severity === 'error')
}

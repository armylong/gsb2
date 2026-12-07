export interface AppliedSpan {
  matchId: string
  ruleId: string
  labelId: string
  start: number
  end: number
  oldText: string
  newText: string
  zeroLength: boolean
}

export type Segment =
  | { kind: 'same'; text: string }
  | {
      kind: 'change'
      text: string
      matchId: string
      ruleId: string
      start: number
      end: number
      zeroLength: boolean
    }

/**
 * 按已应用命中把原稿/新稿切成可对照的片段。
 * 命中互不重叠（引擎已保证），空命中表现为插入点。
 */
export function replaySegments(before: string, spans: AppliedSpan[]): Segment[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start)
  const segments: Segment[] = []
  let prev = 0

  for (const s of sorted) {
    if (s.start > prev) {
      segments.push({ kind: 'same', text: before.slice(prev, s.start) })
    }
    segments.push({
      kind: 'change',
      text: before.slice(s.start, s.end),
      matchId: s.matchId,
      ruleId: s.ruleId,
      start: s.start,
      end: s.end,
      zeroLength: s.zeroLength,
    })
    prev = s.end
  }
  if (prev < before.length) {
    segments.push({ kind: 'same', text: before.slice(prev) })
  }
  return segments
}

export interface DiffStat {
  added: number
  removed: number
}

export type DiffOp =
  | { type: 'equal'; text: string }
  | { type: 'insert'; text: string }
  | { type: 'delete'; text: string }

/** 字符级 LCS 差异，展签都很短，O(nm) 足够；返回操作序列与增删字符数 */
export function lcsDiff(before: string, after: string): { ops: DiffOp[]; stat: DiffStat } {
  const a = [...before]
  const b = [...after]
  const n = a.length
  const m = b.length
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }

  const ops: DiffOp[] = []
  const push = (type: DiffOp['type'], ch: string) => {
    const last = ops[ops.length - 1]
    if (last && last.type === type) last.text += ch
    else ops.push({ type, text: ch })
  }

  let i = 0
  let j = 0
  let added = 0
  let removed = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push('equal', a[i])
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      push('delete', a[i])
      removed++
      i++
    } else {
      push('insert', b[j])
      added++
      j++
    }
  }
  while (i < n) {
    push('delete', a[i])
    removed++
    i++
  }
  while (j < m) {
    push('insert', b[j])
    added++
    j++
  }
  return { ops, stat: { added, removed } }
}

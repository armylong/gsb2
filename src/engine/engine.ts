import type {
  Cell,
  ExpandedRow,
  PatternDoc,
  PatternRow,
  ReadDir,
  RowIssue,
  SegmentIssue,
  Stitch,
  TrialEdit,
} from './types'
import { stitch } from './stitch'

/** 一份样图在某次试改下的有效行(应用试改后的记号与重复数) */
export interface EffectiveRow {
  source: PatternRow
  motif: Stitch[]
  repeat: number
}

function rowRepeat(doc: PatternDoc, row: PatternRow, edits: TrialEdit[]): number {
  const edit = edits.find((e) => e.rowId === row.id)
  if (edit?.repeat != null) return edit.repeat
  return row.repeatOverride ?? doc.repeat
}

function rowMotif(row: PatternRow, edits: TrialEdit[]): Stitch[] {
  const edit = edits.find((e) => e.rowId === row.id)
  return edit?.motif ? edit.motif.map((s) => ({ ...s })) : row.motif.map((s) => ({ ...s }))
}

/** 应用试改, 得到每行实际使用的 motif 与重复份数 */
export function effectiveRows(doc: PatternDoc, edits: TrialEdit[] = []): EffectiveRow[] {
  return doc.rows.map((row) => ({
    source: row,
    motif: rowMotif(row, edits),
    repeat: rowRepeat(doc, row, edits),
  }))
}

/** 往返织: 偶数行(0 起)从左向右, 奇数行从右向左; 顺向织始终从左向右 */
export function directionOf(mode: PatternDoc['mode'], rowIndex: number): ReadDir {
  if (mode === 'circular') return 'ltr'
  return rowIndex % 2 === 0 ? 'ltr' : 'rtl'
}

interface BuildResult {
  rows: ExpandedRow[]
  /** 第一行行前与起针数对不上的差额 */
  castOnMismatch: number
}

/**
 * 展开整份图解并逐行核算针数。
 *
 * 行前针数链: 第一行取起针数, 之后每行 = 上一行行后针数。
 * 每份花样单独记账, 哪一份塞不下就在那一份上标溢出, 其它份照常展开。
 */
export function build(doc: PatternDoc, edits: TrialEdit[] = []): BuildResult {
  const effective = effectiveRows(doc, edits)
  const expanded: ExpandedRow[] = []
  let carry = doc.castOn

  effective.forEach((er, rowIndex) => {
    const { motif, repeat, source } = er
    const dir = directionOf(doc.mode, rowIndex)
    const edge = doc.edge
    const before = carry

    const cells: Cell[] = []
    const segmentIssues: SegmentIssue[] = []
    const issues: RowIssue[] = []

    // 段级分配: 左边针 + N 份花样 + 右边针, 每段记录从第几针开始吃
    let cursor = 1
    const placeSegment = (
      segment: Cell['segment'],
      stitches: Stitch[],
      issueFor?: number,
    ): void => {
      const segStart = cursor
      stitches.forEach((s, i) => {
        cells.push({
          // visualIndex 在行内唯一, 避免左右边针都叫 edge:0 造成重复 key
          key: `${source.id}:cell:${cells.length}`,
          rowIndex,
          segment,
          indexInSegment: i,
          visualIndex: cells.length,
          stitch: { ...s },
          consumeStart: cursor,
          consumeEnd: cursor + s.consumes - 1,
        })
        cursor += s.consumes
      })
      if (issueFor != null) {
        const needed = stitches.reduce((sum, s) => sum + s.consumes, 0)
        const overflow = segStart + needed - 1 > before
        segmentIssues.push({
          segment: issueFor,
          startNeedle: overflow ? -1 : segStart,
          needed,
          missing: overflow ? segStart + needed - 1 - before : 0,
          overflow,
        })
      }
    }

    // 左边针
    placeSegment(
      'edge',
      Array.from({ length: edge }, () => stitch('K')),
    )
    // N 份花样
    for (let r = 0; r < repeat; r++) {
      placeSegment(r, motif, r)
    }
    // 右边针
    placeSegment(
      'edge',
      Array.from({ length: edge }, () => stitch('K')),
    )

    const needed = cells.reduce((sum, c) => sum + c.stitch.consumes, 0)
    const after = cells.reduce((sum, c) => sum + c.stitch.produces, 0)
    const overflowSegments = segmentIssues.filter((i) => i.overflow)
    const slack = before > needed

    if (overflowSegments.length > 0) {
      const miss = overflowSegments.reduce((sum, i) => sum + i.missing, 0)
      issues.push({
        level: 'error',
        code: 'overflow',
        message: `行前只有 ${before} 针, 本行要吃 ${needed} 针, 第 ${overflowSegments
          .map((i) => i.segment + 1)
          .join('、')} 份花样塞不下(共缺 ${miss} 针)`,
      })
    }
    if (slack) {
      issues.push({
        level: 'warning',
        code: 'slack',
        message: `行前多出 ${before - needed} 针没被吃掉(上一行比本行宽), 核对是否漏针`,
      })
    }

    expanded.push({
      rowIndex,
      source,
      repeat,
      dir,
      slack,
      before,
      after,
      needed,
      cells,
      segmentIssues,
      issues,
    })

    // 行后针数即使溢出也按格子产出计算, 让针数链继续可看
    carry = after
  })

  const first = expanded[0]
  const castOnMismatch = first ? first.needed - doc.castOn : 0
  if (first && castOnMismatch !== 0) {
    first.issues.unshift({
      level: 'error',
      code: 'caston-mismatch',
      message: `起针 ${doc.castOn} 针, 但第一行要吃 ${first.needed} 针, 对不上`,
    })
  }

  return { rows: expanded, castOnMismatch }
}

/**
 * 按读法方向给出格子的实际编织顺序。
 * ltr 时即视觉顺序; rtl 时从最右一格开始, 每格仍按 consumes 连吃。
 */
export function readingOrder(row: ExpandedRow): Cell[] {
  return row.dir === 'ltr' ? [...row.cells] : [...row.cells].reverse()
}

/** 读到第 n 针(已吃针数)时, 当前落在哪个格子上; 读完整行返回 null */
export function cellAtConsumed(row: ExpandedRow, consumed: number): Cell | null {
  const order = readingOrder(row)
  let eaten = 0
  for (const cell of order) {
    if (consumed >= eaten && consumed < eaten + cell.stitch.consumes) {
      return cell
    }
    eaten += cell.stitch.consumes
  }
  return null
}

/** 原稿与试改两份展开结果, 从第几行开始针数不一样(返回行序号; 完全一致返回 -1) */
export function firstDivergence(
  original: ExpandedRow[],
  trial: ExpandedRow[],
): number {
  const n = Math.max(original.length, trial.length)
  for (let i = 0; i < n; i++) {
    const a = original[i]
    const b = trial[i]
    if (!a || !b || a.before !== b.before || a.after !== b.after || a.needed !== b.needed) {
      return i
    }
  }
  return -1
}

/** 行内逐格读法文字(按方向), 供打印与走行提示使用 */
export function rowNarration(row: ExpandedRow): string[] {
  return readingOrder(row).map((cell, i) => {
    const segName = cell.segment === 'edge' ? '边针' : `花样第 ${cell.segment + 1} 份`
    const eat =
      cell.stitch.consumes === 1
        ? `第 ${cell.consumeStart} 针`
        : `第 ${cell.consumeStart}–${cell.consumeEnd} 针(两针并一针)`
    return `${i + 1}. [${segName}] ${eat} → ${cell.stitch.kind}`
  })
}

// 贪心断行排版：
// - 逐组填充：普通词各自成组，No./Fig. 等引导词与后续编号粘成不可拆组；
// - 栏宽不足时先在合法断点处断开，行尾加连字符；
// - 硬连字符断点保留原文连字符，软连字符是校样临时添加；
// - 整组放不下且无可用断点时移到下一行；空行仍放不下才标红溢出；
// - 段落分隔强制另起一段。
//
// 坐标约定：WordToken.breaks[].index 是相对 token.text 的偏移；
// 排版内部一律换算成源文绝对偏移（token.start + index）再比较。

import type {
  Fragment,
  LayoutLine,
  LayoutResult,
  MeasureFn,
  Token,
  WordToken,
} from './types'

interface WordSlice {
  kind: 'word'
  token: WordToken
  /** 待排部分在源文中的绝对起止偏移 */
  start: number
  end: number
}

interface SpaceCell {
  kind: 'space'
  srcPos: number
}

type Cell = WordSlice | SpaceCell

/** 不可拆组：组内空格不是换行点 */
interface Group {
  cells: Cell[]
  paragraph: number
  /** 与前一组之间的空格源文位置（同段内才有） */
  leadingSpace: number | null
}

interface AbsBreak {
  /** 源文绝对偏移 */
  absIndex: number
  hard: boolean
  origin: WordToken['breaks'][number]['origin']
}

function sliceText(c: WordSlice): string {
  return c.token.text.slice(c.start - c.token.start, c.end - c.token.start)
}

function cellText(c: Cell): string {
  return c.kind === 'space' ? ' ' : sliceText(c)
}

/** 切片内部可用断点，返回源文绝对偏移 */
function viableBreaks(c: WordSlice): AbsBreak[] {
  return c.token.breaks
    .map((b) => ({ absIndex: c.token.start + b.index, hard: b.hard, origin: b.origin }))
    .filter((b) => b.absIndex > c.start && b.absIndex < c.end)
}

function buildGroups(tokens: Token[]): Group[] {
  const groups: Group[] = []
  let paragraph = 0
  let current: Group | null = null
  let pendingSpace: number | null = null

  const pushCurrent = (): void => {
    if (current && current.cells.length) groups.push(current)
    current = null
  }

  for (const token of tokens) {
    if (token.kind === 'space') {
      if (token.paragraphBreak) {
        pushCurrent()
        paragraph++
        pendingSpace = null
      } else if (current) {
        const lastWord = [...current.cells].reverse().find((c): c is WordSlice => c.kind === 'word')
        if (lastWord?.token.glueAfter) {
          current.cells.push({ kind: 'space', srcPos: token.start })
        } else {
          pushCurrent()
          pendingSpace = token.start
        }
      } else {
        pendingSpace = token.start
      }
      continue
    }

    if (!current) current = { cells: [], paragraph, leadingSpace: pendingSpace }
    current.cells.push({ kind: 'word', token, start: token.start, end: token.end })
    pendingSpace = null
    if (!token.glueAfter) pushCurrent()
  }
  pushCurrent()
  return groups
}

function measureCells(cells: Cell[], measure: MeasureFn): number {
  return cells.reduce((sum, c) => sum + measure(cellText(c)), 0)
}

export function layout(
  tokens: Token[],
  width: number,
  fontSize: number,
  measure: MeasureFn,
): LayoutResult {
  const groups = buildGroups(tokens)
  const lines: LayoutLine[] = []
  let lineFragments: Fragment[] = []
  let lineOverflow = false
  let lineParagraph = groups[0]?.paragraph ?? 0
  let paragraphStart = true
  let used = 0
  let overflowCount = 0

  const queue: Group[] = groups.map((g) => ({
    paragraph: g.paragraph,
    cells: g.cells.map((c) => ({ ...c })),
    leadingSpace: g.leadingSpace,
  }))

  const pushLine = (): void => {
    lines.push({
      id: `L${lines.length}`,
      index: lines.length,
      paragraph: lineParagraph,
      fragments: lineFragments,
      paragraphStart,
      overflow: lineOverflow,
    })
    lineFragments = []
    lineOverflow = false
    used = 0
    paragraphStart = false
  }

  const ensureParagraph = (p: number): void => {
    if (p !== lineParagraph) {
      if (lineFragments.length) pushLine()
      lineParagraph = p
      paragraphStart = true
    } else if (lineFragments.length === 0) {
      paragraphStart = true
    }
  }

  /** 组前空格宽度：行首或上一行刚断词时为 0 */
  const leadingWidth = (group: Group): number => {
    if (group.leadingSpace === null || lineFragments.length === 0) return 0
    const prev = lineFragments[lineFragments.length - 1]
    return prev && prev.hyphen !== 'none' ? 0 : measure(' ')
  }

  /** 排放组前空格；返回是否已排 */
  const emitLeadingSpace = (group: Group): void => {
    if (group.leadingSpace === null || lineFragments.length === 0) return
    const prev = lineFragments[lineFragments.length - 1]
    if (prev && prev.hyphen !== 'none') return
    lineFragments.push({
      tokenId: '',
      text: ' ',
      srcStart: group.leadingSpace,
      srcEnd: group.leadingSpace,
      hyphen: 'none',
      overflow: false,
    })
    used += measure(' ')
  }

  interface Chosen {
    cellIdx: number
    absIndex: number
    hard: boolean
    origin: AbsBreak['origin']
  }

  /** 在组内找最靠右、且左半段（含前缀与连字符）放得下的断点 */
  const findBreak = (group: Group): Chosen | null => {
    const leadW = leadingWidth(group)
    for (let ci = group.cells.length - 1; ci >= 0; ci--) {
      const c = group.cells[ci]
      if (c.kind !== 'word') continue
      const baseWidth = leadW + measureCells(group.cells.slice(0, ci), measure)
      for (const b of [...viableBreaks(c)].reverse()) {
        const left = c.token.text.slice(
          c.start - c.token.start,
          b.absIndex - c.token.start,
        )
        const leftShown = b.hard ? left : left + '-'
        if (used + baseWidth + measure(leftShown) <= width) {
          return { cellIdx: ci, absIndex: b.absIndex, hard: b.hard, origin: b.origin }
        }
      }
    }
    return null
  }

  /** 组内最早的合法断点（空行也放不下时兜底） */
  const earliestBreak = (group: Group): Chosen | null => {
    for (let ci = 0; ci < group.cells.length; ci++) {
      const c = group.cells[ci]
      if (c.kind !== 'word') continue
      const b = viableBreaks(c)[0]
      if (b) return { cellIdx: ci, absIndex: b.absIndex, hard: b.hard, origin: b.origin }
    }
    return null
  }

  const emitSplit = (group: Group, chosen: Chosen, forceOverflow: boolean): void => {
    emitLeadingSpace(group)
    const c = group.cells[chosen.cellIdx] as WordSlice
    for (let ci = 0; ci < chosen.cellIdx; ci++) {
      const pc = group.cells[ci]
      lineFragments.push({
        tokenId: pc.kind === 'word' ? pc.token.id : '',
        text: cellText(pc),
        srcStart: pc.kind === 'word' ? pc.start : pc.srcPos,
        srcEnd: pc.kind === 'word' ? pc.end : pc.srcPos,
        hyphen: 'none',
        overflow: false,
      })
      used += measure(cellText(pc))
    }
    const left = c.token.text.slice(c.start - c.token.start, chosen.absIndex - c.token.start)
    const leftShown = chosen.hard ? left : left + '-'
    const leftOverflow = forceOverflow || used + measure(leftShown) > width
    if (leftOverflow) {
      overflowCount++
      lineOverflow = true
    }
    lineFragments.push({
      tokenId: c.token.id,
      text: leftShown,
      srcStart: c.start,
      srcEnd: chosen.absIndex,
      hyphen: chosen.hard ? 'hard' : 'soft',
      origin: chosen.origin,
      overflow: leftOverflow,
    })
    used += measure(leftShown)
    pushLine()
    queue[0] = {
      paragraph: group.paragraph,
      leadingSpace: null,
      cells: [{ kind: 'word', token: c.token, start: chosen.absIndex, end: c.end }],
    }
  }

  const placeGroup = (group: Group): void => {
    ensureParagraph(group.paragraph)
    const fullWidth = measureCells(group.cells, measure)
    const spaceWidth = leadingWidth(group)

    // 1. 整组放得下
    if (used + spaceWidth + fullWidth <= width) {
      emitLeadingSpace(group)
      for (const c of group.cells) {
        lineFragments.push({
          tokenId: c.kind === 'word' ? c.token.id : '',
          text: cellText(c),
          srcStart: c.kind === 'word' ? c.start : c.srcPos,
          srcEnd: c.kind === 'word' ? c.end : c.srcPos,
          hyphen: 'none',
          overflow: false,
        })
        used += measure(cellText(c))
      }
      queue.shift()
      return
    }

    // 2. 找放得下的断点
    const chosen = findBreak(group)
    if (chosen) {
      emitSplit(group, chosen, false)
      return
    }

    // 3. 非空行：整组移到下一行重试
    if (lineFragments.length > 0) {
      pushLine()
      return
    }

    // 4. 空行：退而使用最早断点（左半段可能仍溢出）
    const earliest = earliestBreak(group)
    if (earliest) {
      emitSplit(group, earliest, true)
      return
    }

    // 5. 完全没有合法断点：整组溢出
    overflowCount++
    lineOverflow = true
    emitLeadingSpace(group)
    for (const c of group.cells) {
      lineFragments.push({
        tokenId: c.kind === 'word' ? c.token.id : '',
        text: cellText(c),
        srcStart: c.kind === 'word' ? c.start : c.srcPos,
        srcEnd: c.kind === 'word' ? c.end : c.srcPos,
        hyphen: 'none',
        overflow: c.kind === 'word',
      })
      used += measure(cellText(c))
    }
    queue.shift()
  }

  while (queue.length > 0) placeGroup(queue[0])
  if (lineFragments.length > 0) pushLine()

  return { lines, width, fontSize, overflowCount }
}

/**
 * 临界宽度：二分查找仍能不溢出排下全部内容的最小栏宽。
 * 若在 maxWidth 内始终溢出，返回 overflow: true 与 maxWidth。
 */
export function criticalWidth(
  tokens: Token[],
  fontSize: number,
  measure: MeasureFn,
  maxWidth = 1200,
): { width: number; overflow: boolean } {
  const at = (w: number): LayoutResult => layout(tokens, w, fontSize, measure)
  if (at(maxWidth).overflowCount > 0) {
    return { width: maxWidth, overflow: true }
  }
  let lo = 1
  let hi = maxWidth
  while (lo < hi) {
    const mid = (lo + hi) / 2
    if (at(mid).overflowCount === 0) hi = mid
    else lo = mid + 0.5
  }
  return { width: Math.ceil(lo * 2) / 2, overflow: false }
}

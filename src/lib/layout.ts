/**
 * 竖排抄帖排版引擎（纯函数，不依赖 Vue，可在 Node 下直接跑自检）。
 *
 * 数据流：
 *   原稿文本
 *     -> tokenize（字 + offset + 类别 + 段号）
 *     -> buildParagraphCells（按老师勾选的合占规则切「格」）
 *     -> 事件流 / 分段（段标记 = 强制列界；接续模式的段间留白是空白槽）
 *     -> 列划分：
 *          autoFix=false：每 R 个槽切一列（老师看到的原始排法 + 圈出的问题）
 *          autoFix=true ：段内 DP 求「违规最少、留白最少」的列界
 *     -> 分页（每帖 C 列，右起）
 *     -> 避头尾检测（列首 / 列尾禁则）+ offset 映射 + 选区反查
 */
import {
  HEAD_FORBIDDEN,
  TAIL_FORBIDDEN,
  classifyChar,
  tokenize,
  type TokenizeResult,
} from './text'
import type {
  Cell,
  CellLocation,
  LayoutResult,
  LayoutSettings,
  ParagraphInfo,
  SelectionTrace,
  Slot,
  SourceRange,
  Violation,
  CharRef,
  Column,
  SheetPage,
} from './types'

export function clampSettings(s: LayoutSettings): LayoutSettings {
  const clamp = (v: number, lo: number, hi: number, dft: number) =>
    Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : dft
  return {
    rowsPerCol: clamp(s.rowsPerCol, 4, 20, 12),
    colsPerSheet: clamp(s.colsPerSheet, 1, 12, 5),
    paragraphMode: s.paragraphMode === 'continue' ? 'continue' : 'new-column',
    gapCells: clamp(s.gapCells, 0, 4, 1),
    merges: { ...s.merges },
  }
}

/* ------------------------------------------------------------------ */
/* 1. 切格：决定哪些字合占一个格子                                      */
/* ------------------------------------------------------------------ */

function buildParagraphCells(pchars: CharRef[], merges: LayoutSettings['merges']): Cell[] {
  const cells: Cell[] = []

  const appendSingle = (c: CharRef) => {
    cells.push({ id: `c${c.seq}`, chars: [c], pairDir: 'v' })
  }
  const lastCell = (): Cell | undefined => cells[cells.length - 1]

  let i = 0
  while (i < pchars.length) {
    const c = pchars[i]
    const next = pchars[i + 1]

    // 规则 A：连续两个数字合占一格（如 12 -> 一格内左右两个小字）
    if (merges.digitPair && c.cls === 'digit' && next && next.cls === 'digit') {
      cells.push({ id: `c${c.seq}`, chars: [c, next], pairDir: 'h' })
      i += 2
      continue
    }

    // 规则 C-开：左引号 / 左括号与后面的字合占（「留给后面的字」）
    if (merges.quoteAttach && c.cls === 'quote-open' && next) {
      cells.push({ id: `c${c.seq}`, chars: [c, next], pairDir: 'v' })
      i += 2
      continue
    }

    // 规则 B：句读标点附到前一个单字格
    if (
      merges.punctAttach &&
      (c.cls === 'punct-stop' || c.cls === 'punct-comma') &&
      HEAD_FORBIDDEN.has(c.ch)
    ) {
      const last = lastCell()
      if (last && last.chars.length === 1) {
        last.chars.push(c)
        last.pairDir = 'v'
        i += 1
        continue
      }
    }

    // 规则 C-闭：右引号 / 右括号附到前一个单字格
    if (merges.quoteAttach && c.cls === 'quote-close') {
      const last = lastCell()
      if (last && last.chars.length === 1) {
        last.chars.push(c)
        last.pairDir = 'v'
        i += 1
        continue
      }
    }

    appendSingle(c)
    i += 1
  }
  return cells
}

/* ------------------------------------------------------------------ */
/* 2. 展开为事件流并按「强制列界」分段                                  */
/* ------------------------------------------------------------------ */

type Seed = { kind: 'cell'; cell: Cell } | { kind: 'blank'; reason: 'gap' }
type Event = { ev: 'seed'; seed: Seed } | { ev: 'force' }
type Segment = Seed[]

function buildEvents(tokens: TokenizeResult, settings: LayoutSettings): Event[] {
  const events: Event[] = []
  tokens.paragraphs.forEach((p, pi) => {
    const pchars = tokens.chars.slice(p.start, p.end)
    const cells = buildParagraphCells(pchars, settings.merges)
    for (const cell of cells) events.push({ ev: 'seed', seed: { kind: 'cell', cell } })
    if (pi < tokens.paragraphs.length - 1) {
      if (settings.paragraphMode === 'new-column') {
        events.push({ ev: 'force' }) // 新段另起一列：当前列尾部补 pad 留白
      } else if (settings.gapCells > 0) {
        for (let g = 0; g < settings.gapCells; g++) {
          events.push({ ev: 'seed', seed: { kind: 'blank', reason: 'gap' } })
        }
      }
    }
  })
  return events
}

function splitSegments(events: Event[]): Segment[] {
  const segments: Segment[] = []
  let cur: Segment = []
  for (const e of events) {
    if (e.ev === 'force') {
      if (cur.length) segments.push(cur)
      cur = []
    } else {
      cur.push(e.seed)
    }
  }
  if (cur.length) segments.push(cur)
  return segments
}

/* ------------------------------------------------------------------ */
/* 3. 列划分                                                           */
/* ------------------------------------------------------------------ */

function headBadChar(cell: Cell): CharRef | null {
  const first = cell.chars[0]
  return HEAD_FORBIDDEN.has(first.ch) ? first : null
}

function tailBadChar(cell: Cell): CharRef | null {
  const last = cell.chars[cell.chars.length - 1]
  return TAIL_FORBIDDEN.has(last.ch) ? last : null
}

/** 一个候选列块的违规数（只看块内第一个 / 最后一个字格，忽略首尾留白槽） */
function chunkViolationCount(chunk: Seed[]): number {
  const cellSeeds = chunk.filter((s): s is { kind: 'cell'; cell: Cell } => s.kind === 'cell')
  if (cellSeeds.length === 0) return 0
  let n = 0
  if (headBadChar(cellSeeds[0].cell)) n += 1
  const last = cellSeeds[cellSeeds.length - 1].cell
  if (tailBadChar(last)) n += 1
  return n
}

/** 基线排法：每 R 个槽切一列，段尾不足 R 补 pad */
function greedyChunks(segments: Segment[], R: number): Seed[][] {
  const chunks: Seed[][] = []
  for (const seg of segments) {
    for (let i = 0; i < seg.length; i += R) chunks.push(seg.slice(i, i + R))
  }
  return chunks
}

const VIOLATION_WEIGHT = 1_000_000

/**
 * 自动避头尾：段内 DP 找最优列界。
 * 代价 = 违规数 * 大权重 + 列内补白数(R - 块长)。
 * 因此先把违规压到最少（基线方案本身是候选，不会更差），
 * 再尽量少造短列 / 少留白。
 */
function optimalChunks(segments: Segment[], R: number): Seed[][] {
  const all: Seed[][] = []
  for (const seg of segments) {
    const n = seg.length
    const dp = new Array<number>(n + 1).fill(Infinity)
    const parent = new Array<number>(n + 1).fill(-1)
    dp[0] = 0
    for (let i = 1; i <= n; i++) {
      for (let len = 1; len <= Math.min(R, i); len++) {
        const j = i - len
        const chunk = seg.slice(j, i)
        const cost = chunkViolationCount(chunk) * VIOLATION_WEIGHT + (R - chunk.length)
        const total = dp[j] + cost
        if (total < dp[i]) {
          dp[i] = total
          parent[i] = j
        }
      }
    }
    // 回溯
    const chunks: Seed[][] = []
    let i = n
    while (i > 0) {
      const j = parent[i]
      chunks.push(seg.slice(j, i))
      i = j
    }
    chunks.reverse()
    all.push(...chunks)
  }
  return all
}

/** 把列块转成带行号、补满 pad 的 Column */
function columnsFromChunks(chunks: Seed[][], R: number): Column[] {
  return chunks.map((chunk, index) => {
    const slots: Slot[] = chunk.map((seed, row) =>
      seed.kind === 'cell'
        ? { row, kind: 'cell' as const, cell: seed.cell }
        : { row, kind: 'blank' as const, blankReason: seed.reason },
    )
    while (slots.length < R) slots.push({ row: slots.length, kind: 'blank', blankReason: 'pad' })
    return { index, slots }
  })
}

/** 轻量扫描列违规的 key 集合（用于自动调整前后对比说明） */
function scanViolationKeys(columns: Column[], C: number): Set<string> {
  const keys = new Set<string>()
  for (const col of columns) {
    const content = col.slots.filter((s) => s.kind === 'cell' && s.cell)
    const first = content[0]?.cell
    const last = content[content.length - 1]?.cell
    if (first) {
      const bad = headBadChar(first)
      if (bad) keys.add(`head:${bad.offset}`)
    }
    if (last) {
      const bad = tailBadChar(last)
      if (bad) keys.add(`tail:${bad.offset}`)
    }
  }
  void C
  return keys
}

/* ------------------------------------------------------------------ */
/* 4. 组装结果：分页、违规、映射                                        */
/* ------------------------------------------------------------------ */

function makeViolation(args: {
  kind: 'head' | 'tail'
  bad: CharRef
  slot: Slot
  colIndex: number
  pageIndex: number
  colInPage: number
  hasNeighbor: boolean
}): Violation {
  const { kind, bad, slot, colIndex, pageIndex, colInPage, hasNeighbor } = args
  const cell = slot.cell!
  const charSlot = Math.max(0, cell.chars.findIndex((c) => c.offset === bad.offset))
  const neighborColIndex = kind === 'head' ? colIndex - 1 : colIndex + 1
  const rule =
    kind === 'head'
      ? `列首禁则：「${bad.ch}」${/[”’」』）】》〉]/.test(bad.ch) ? '是右引号/右括号' : '是句读标点'}，不能放在一竖列的最上头`
      : `列尾禁则：「${bad.ch}」是左引号/左括号，要留给后面的字，不能落在一竖列的最底下`
  return {
    key: `${kind}:${bad.offset}`,
    kind,
    char: bad,
    cellId: cell.id,
    colIndex,
    pageIndex,
    colInPage,
    row: slot.row,
    charSlot,
    rule,
    neighborColIndex: hasNeighbor ? neighborColIndex : null,
    acrossPage: false, // 由 computeLayout 按每帖列数 C 回填
  }
}

export function computeLayout(rawText: string, rawSettings: LayoutSettings, autoFix = false): LayoutResult {
  const settings = clampSettings(rawSettings)
  const text = rawText ?? ''
  const tokens = tokenize(text)

  const paragraphInfos: ParagraphInfo[] = tokens.paragraphs.map((p) => ({
    index: p.index,
    text: p.text.replace(/\r?\n/g, ''),
    startOffset: p.rawStart,
    charCount: p.end - p.start,
    cellCount: 0,
  }))

  const events = buildEvents(tokens, settings)
  const segments = splitSegments(events)
  const R = settings.rowsPerCol
  const C = settings.colsPerSheet

  // 基线列（始终算一份，用于对比自动调整到底动了什么）
  const greedyColumns = columnsFromChunks(greedyChunks(segments, R), R)
  const baselineKeys = scanViolationKeys(greedyColumns, C)

  const chunks = autoFix ? optimalChunks(segments, R) : greedyChunks(segments, R)
  const columns = columnsFromChunks(chunks, R)

  // 统计每段格子数
  for (const col of columns) {
    for (const s of col.slots) {
      if (s.kind === 'cell' && s.cell) {
        const para = s.cell.chars[0].paragraph
        if (paragraphInfos[para]) paragraphInfos[para].cellCount += 1
      }
    }
  }

  const pages: SheetPage[] = []
  for (let i = 0; i < columns.length; i += C) {
    pages.push({ index: pages.length, columns: columns.slice(i, i + C) })
  }

  const offsetMap = new Map<number, CellLocation>()
  const cellMap = new Map<string, { colIndex: number; row: number }>()
  const offsetCell = new Map<number, Cell>()
  const violations: Violation[] = []

  let mergedCellCount = 0
  let blankSlotCount = 0

  for (const col of columns) {
    const pageIndex = Math.floor(col.index / C)
    const colInPage = col.index % C

    const contentSlots = col.slots.filter((s) => s.kind === 'cell' && s.cell)
    const firstSlot = contentSlots[0]
    const lastSlot = contentSlots[contentSlots.length - 1]

    if (firstSlot && firstSlot.cell) {
      const bad = headBadChar(firstSlot.cell)
      if (bad) {
        const v = makeViolation({
          kind: 'head', bad, slot: firstSlot, colIndex: col.index, pageIndex, colInPage,
          hasNeighbor: col.index - 1 >= 0,
        })
        if (v.neighborColIndex !== null) v.acrossPage = Math.floor(v.neighborColIndex / C) !== pageIndex
        violations.push(v)
      }
    }
    if (lastSlot && lastSlot !== firstSlot && lastSlot.cell) {
      const bad = tailBadChar(lastSlot.cell)
      if (bad) {
        const v = makeViolation({
          kind: 'tail', bad, slot: lastSlot, colIndex: col.index, pageIndex, colInPage,
          hasNeighbor: col.index + 1 < columns.length,
        })
        if (v.neighborColIndex !== null) v.acrossPage = Math.floor(v.neighborColIndex / C) !== pageIndex
        violations.push(v)
      }
    } else if (lastSlot && lastSlot === firstSlot && lastSlot.cell) {
      // 整列只有一个字格：首尾集合互斥，最多命中一个
      const badTail = tailBadChar(lastSlot.cell)
      if (badTail) {
        const v = makeViolation({
          kind: 'tail', bad: badTail, slot: lastSlot, colIndex: col.index, pageIndex, colInPage,
          hasNeighbor: col.index + 1 < columns.length,
        })
        if (v.neighborColIndex !== null) v.acrossPage = Math.floor(v.neighborColIndex / C) !== pageIndex
        violations.push(v)
      }
    }

    for (const slot of col.slots) {
      if (slot.kind === 'blank') {
        blankSlotCount += 1
        continue
      }
      const cell = slot.cell
      if (!cell) continue
      cellMap.set(cell.id, { colIndex: col.index, row: slot.row })
      if (cell.chars.length > 1) mergedCellCount += 1
      cell.chars.forEach((c, charSlot) => {
        offsetMap.set(c.offset, {
          offset: c.offset,
          seq: c.seq,
          cellId: cell.id,
          colIndex: col.index,
          pageIndex,
          colInPage,
          row: slot.row,
          charSlot,
        })
        offsetCell.set(c.offset, cell)
      })
    }
  }

  // 自动调整说明：基线里有、调整后消失的违规
  const repairNotes: string[] = []
  if (autoFix) {
    const nowKeys = new Set(violations.map((v) => v.key))
    for (const key of baselineKeys) {
      if (!nowKeys.has(key)) {
        const [kind, offStr] = key.split(':')
        const off = Number(offStr)
        const ch = text[off]
        repairNotes.push(
          kind === 'head'
            ? `已调整列界与留白，让「${ch}」退回格内，不再顶在列首`
            : `已调整列界与留白，把列尾的「${ch}」和后面的字安排到同一阅读节奏`,
        )
      }
    }
    if (columns.length !== greedyColumns.length) {
      repairNotes.push(`列数由 ${greedyColumns.length} 列变为 ${columns.length} 列（新增的短列以留白补足，格子总数不变）`)
    }
    if (repairNotes.length === 0 && violations.length > 0) {
      repairNotes.push('当前规则下仍有无法只靠挪列界消除的限制点，可在左侧勾选「标点 / 引号合占一格」或切换段落排版后再看')
    }
  }

  return {
    text,
    settings,
    paragraphs: paragraphInfos,
    columns,
    pages,
    violations,
    offsetMap,
    cellMap,
    offsetCell,
    repairNotes,
    autoFixApplied: autoFix,
    stats: {
      charCount: tokens.chars.length,
      cellCount: cellMap.size,
      mergedCellCount,
      blankSlotCount,
      columnCount: columns.length,
      pageCount: pages.length,
      violationCount: violations.length,
    },
  }
}

/* ------------------------------------------------------------------ */
/* 5. 原稿选区反查                                                      */
/* ------------------------------------------------------------------ */

export function traceSelection(layout: LayoutResult, range: SourceRange | null): SelectionTrace | null {
  if (!range || range.end <= range.start) return null
  const { start, end } = range

  const hitOffsets: number[] = []
  for (let off = start; off < end && off < layout.text.length; off++) {
    if (layout.offsetMap.has(off)) hitOffsets.push(off)
  }
  if (hitOffsets.length === 0) {
    return {
      range,
      text: layout.text.slice(start, end),
      chars: [],
      cells: [],
      columns: [],
      pages: [],
      mergedDigits: [],
    }
  }

  const chars: CharRef[] = []
  const cellOrder: Cell[] = []
  const seenCells = new Set<string>()
  const colRowMap = new Map<number, { pageIndex: number; colInPage: number; rows: Set<number> }>()
  const pageSet = new Set<number>()

  for (const off of hitOffsets) {
    const cell = layout.offsetCell.get(off)!
    const loc = layout.offsetMap.get(off)!
    const ch = cell.chars.find((c) => c.offset === off)!
    chars.push(ch)
    if (!seenCells.has(cell.id)) {
      seenCells.add(cell.id)
      cellOrder.push(cell)
    }
    const entry = colRowMap.get(loc.colIndex) ?? { pageIndex: loc.pageIndex, colInPage: loc.colInPage, rows: new Set<number>() }
    entry.rows.add(loc.row)
    colRowMap.set(loc.colIndex, entry)
    pageSet.add(loc.pageIndex)
  }

  const cells = cellOrder.map((cell) => ({
    cell,
    location: layout.offsetMap.get(cell.chars[0].offset)!,
  }))

  const columns = [...colRowMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([colIndex, e]) => ({
      colIndex,
      pageIndex: e.pageIndex,
      colInPage: e.colInPage,
      rows: [...e.rows].sort((a, b) => a - b),
    }))

  const mergedDigits = cellOrder
    .filter((c) => c.pairDir === 'h' && c.chars.every((ch) => classifyChar(ch.ch) === 'digit'))
    .map((cell) => ({ cell, digits: cell.chars.filter((c) => classifyChar(c.ch) === 'digit') }))
    .filter((g) => g.digits.length === 2)

  return {
    range,
    text: layout.text.slice(start, end),
    chars,
    cells,
    columns,
    pages: [...pageSet].sort((a, b) => a - b),
    mergedDigits,
  }
}

/** 找到某个 raw offset 对应的位置（点格子定位原稿 / 焦点找回用） */
export function locateOffset(layout: LayoutResult, offset: number): CellLocation | undefined {
  return layout.offsetMap.get(offset)
}

/** 违规的相邻两列（供检查弹窗并排展示） */
export function adjacentColumnsOf(layout: LayoutResult, v: Violation): { main: Column; neighbor: Column | null } {
  const main = layout.columns[v.colIndex]
  let neighbor: Column | null = null
  if (v.neighborColIndex !== null) neighbor = layout.columns[v.neighborColIndex] ?? null
  return { main, neighbor }
}

import type { Addr, CellValue, ExprNode, Sheet } from './types'
import { COLS, ROWS } from './types'
import { addrName } from './address'
import { OutOfSheetError, formulaText, referencedAddrs, translateAst } from './formula'
import { EMPTY_CELL, recompute } from './sheet'
import { cellDisplay } from './format'

export interface Rect {
  r1: number
  c1: number
  r2: number
  c2: number
}

export function rectOf(a: Addr, b: Addr): Rect {
  return {
    r1: Math.min(a.r, b.r),
    c1: Math.min(a.c, b.c),
    r2: Math.max(a.r, b.r),
    c2: Math.max(a.c, b.c),
  }
}

export function cellsInRect(rect: Rect): Addr[] {
  const out: Addr[] = []
  for (let r = rect.r1; r <= rect.r2; r++)
    for (let c = rect.c1; c <= rect.c2; c++) out.push({ r, c })
  return out
}

export function rectContains(rect: Rect, a: Addr): boolean {
  return a.r >= rect.r1 && a.r <= rect.r2 && a.c >= rect.c1 && a.c <= rect.c2
}

export function rectName(rect: Rect): string {
  const a = addrName({ r: rect.r1, c: rect.c1 })
  const b = addrName({ r: rect.r2, c: rect.c2 })
  return a === b ? a : `${a}:${b}`
}

export interface FillTarget {
  addr: Addr
  key: string
  source: Addr
  sourceKey: string
  dr: number
  dc: number
  formula: string
  /** 有内容会被覆盖 */
  overwrite: boolean
  /** 平移后引用了空格 */
  emptyRefs: string[]
  /** 越界，不会写入 */
  offSheet: string | null
  /** 源格非公式（数字/文字），照抄 */
  copySource: string | null
  /** 源格是空的，目标清空 */
  emptySource: boolean
  note: string
  beforeRaw: string
  /** 内部使用：第一轮扫描暂存的平移结果 */
  ast?: ExprNode | null
  refKeys?: string[]
}

export interface FillPlan {
  sourceRect: Rect
  targetRect: Rect
  targets: FillTarget[]
  writeCount: number
  counts: {
    write: number
    overwrite: number
    offSheet: number
    copyNumber: number
    emptySource: number
    emptyRef: number
  }
  sourceFormulas: { key: string; raw: string; ast: ExprNode }[]
  summary: string
}

export interface AnchorOverride {
  absRow: boolean
  absCol: boolean
}

export function planFill(
  sheet: Sheet,
  sourceRect: Rect,
  targetRect: Rect,
  overrides?: Map<number, AnchorOverride>,
): FillPlan {
  const sourceKeys = new Set(cellsInRect(sourceRect).map(addrName))
  const targets: FillTarget[] = []
  const counts = {
    write: 0,
    overwrite: 0,
    offSheet: 0,
    copyNumber: 0,
    emptySource: 0,
    emptyRef: 0,
  }
  const sourceFormulas: FillPlan['sourceFormulas'] = []
  for (const src of cellsInRect(sourceRect)) {
    const cell = sheet.get(addrName(src))
    if (cell?.ast) sourceFormulas.push({ key: addrName(src), raw: cell.raw, ast: cell.ast })
  }

  for (const dst of cellsInRect(targetRect)) {
    const key = addrName(dst)
    if (sourceKeys.has(key)) continue
    const src = pickSource(sourceRect, dst)
    const srcKey = addrName(src)
    const srcCell = sheet.get(srcKey) ?? EMPTY_CELL
    const dstCell = sheet.get(key) ?? EMPTY_CELL
    const dr = dst.r - src.r
    const dc = dst.c - src.c
    const beforeRaw = dstCell.raw
    const overwrite = dstCell.kind !== 'empty'
    const target: FillTarget = {
      addr: dst,
      key,
      source: src,
      sourceKey: srcKey,
      dr,
      dc,
      formula: '',
      overwrite,
      emptyRefs: [],
      offSheet: null,
      copySource: null,
      emptySource: false,
      ast: null,
      refKeys: [] as string[],
      note: '',
      beforeRaw,
    }

    if (srcCell.kind === 'empty') {
      target.emptySource = true
      target.note = `源格 ${srcKey} 为空，目标会被清空`
      counts.emptySource++
    } else if (!srcCell.ast) {
      target.copySource = srcCell.raw
      target.formula = srcCell.raw
      target.note = `源格 ${srcKey} 不是公式，会照抄「${srcCell.raw}」`
      counts.copyNumber++
    } else {
      let ast: ExprNode
      try {
        ast = translateAst(srcCell.ast, dr, dc, overrides)
        target.formula = formulaText(ast)
      } catch (e) {
        target.offSheet = e instanceof OutOfSheetError ? e.message : '引用无法平移'
        target.note = target.offSheet
        counts.offSheet++
        targets.push(target)
        continue
      }
      target.ast = ast
      // 先记下引用，等所有目标都算完再判断“是否真的空”（同一次填充会补上其中一些格）
      target.refKeys = referencedAddrs(ast).map(addrName)
      target.note = overwrite ? `会覆盖原内容「${beforeRaw}」` : '可直接写入'
    }
    if (overwrite) counts.overwrite++
    if (!target.offSheet && !target.emptySource) counts.write++
    targets.push(target)
  }

  // 第二轮：按“填充后的表”判断空格引用
  const filled = new Set(targets.filter((t) => t.formula.trim() !== '').map((t) => t.key))
  for (const t of targets) {
    if (!t.ast) continue
    const emptyRefs = (t.refKeys ?? []).filter((k) => {
      if (filled.has(k)) return false
      const c = sheet.get(k)
      return !c || c.kind === 'empty' || c.raw.trim() === ''
    })
    t.emptyRefs = emptyRefs
    if (emptyRefs.length) {
      counts.emptyRef++
      const extra = `引用了空格 ${emptyRefs.join('、')}（按 0 计）`
      t.note = t.overwrite ? `会覆盖原内容「${t.beforeRaw}」；${extra}` : extra
    }
    t.ast = null
  }

  const summaryParts: string[] = []
  if (counts.write) summaryParts.push(`可写入 ${counts.write} 格`)
  if (counts.overwrite) summaryParts.push(`其中 ${counts.overwrite} 格有原内容`)
  if (counts.offSheet) summaryParts.push(`越界 ${counts.offSheet} 格`)
  if (counts.emptySource) summaryParts.push(`清空 ${counts.emptySource} 格`)
  if (counts.copyNumber) summaryParts.push(`照抄 ${counts.copyNumber} 格`)

  return {
    sourceRect,
    targetRect,
    targets,
    writeCount: targets.filter((t) => !t.offSheet && !t.emptySource).length,
    counts,
    sourceFormulas,
    summary: targets.length === 0 ? '目标区没有新格子' : summaryParts.join('，'),
  }
}

export function pickSource(sourceRect: Rect, dst: Addr): Addr {
  const h = sourceRect.r2 - sourceRect.r1 + 1
  const w = sourceRect.c2 - sourceRect.c1 + 1
  let r: number
  let c: number
  if (dst.r < sourceRect.r1) r = sourceRect.r2 - ((sourceRect.r1 - dst.r - 1) % h)
  else if (dst.r > sourceRect.r2) r = sourceRect.r1 + ((dst.r - sourceRect.r2 - 1) % h)
  else r = dst.r
  if (dst.c < sourceRect.c1) c = sourceRect.c2 - ((sourceRect.c1 - dst.c - 1) % w)
  else if (dst.c > sourceRect.c2) c = sourceRect.c1 + ((dst.c - sourceRect.c2 - 1) % w)
  else c = dst.c
  return { r, c }
}

export function extendRect(
  sourceRect: Rect,
  direction: 'right' | 'down' | 'left' | 'up',
  distance: number,
): Rect {
  const rect = { ...sourceRect }
  const d = Math.max(1, distance)
  if (direction === 'right') rect.c2 = Math.min(COLS, sourceRect.c2 + d)
  if (direction === 'left') rect.c1 = Math.max(1, sourceRect.c1 - d)
  if (direction === 'down') rect.r2 = Math.min(ROWS, sourceRect.r2 + d)
  if (direction === 'up') rect.r1 = Math.max(1, sourceRect.r1 - d)
  return rect
}

export interface FillCommit {
  changes: { key: string; before: CellValue; afterRaw: string }[]
  skipped: number
}

export function applyFill(sheet: Sheet, plan: FillPlan): FillCommit {
  const changes: FillCommit['changes'] = []
  let skipped = 0
  const seen = new Set<string>()
  for (const t of plan.targets) {
    if (t.offSheet) {
      skipped++
      continue
    }
    if (seen.has(t.key)) continue
    seen.add(t.key)
    const before = sheet.get(t.key) ?? EMPTY_CELL
    changes.push({ key: t.key, before: { ...before }, afterRaw: t.formula })
    if (t.formula.trim() === '') sheet.delete(t.key)
    else sheet.set(t.key, { kind: 'empty', raw: t.formula })
  }
  return { changes, skipped }
}

export interface FillSimulation {
  display: Map<string, string>
  afterCycleCount: number
}

export function simulateFill(sheet: Sheet, plan: FillPlan): FillSimulation {
  const clone: Sheet = new Map()
  for (const [k, cell] of sheet) clone.set(k, { kind: 'empty', raw: cell.raw })
  for (const t of plan.targets) {
    if (t.offSheet) continue
    if (t.formula.trim() === '') clone.delete(t.key)
    else clone.set(t.key, { kind: 'empty', raw: t.formula })
  }
  const report = recompute(clone)
  const display = new Map<string, string>()
  for (const t of plan.targets) {
    display.set(t.key, t.offSheet ? '越界' : cellDisplay(clone.get(t.key)))
  }
  return { display, afterCycleCount: report.cycles.length }
}

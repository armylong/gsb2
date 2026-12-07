import type { CellValue, Sheet } from './types'
import { addrName } from './address'
import { collectRefs } from './parser'
import { formulaText, OutOfSheetError, translateAst } from './formula'
import type { Rect } from './fill'
import { cellsInRect, rectName } from './fill'
import { formatNumber } from './format'

export interface ExportPreviewRow {
  key: string
  source: string
  dr: number
  dc: number
  formula: string
  note: string
  /** 应用填充后实际值（已执行填充时） */
  result: string
  /** 应用填充前的显示值 */
  beforeResult: string
  before: string
}

export interface ExportInput {
  sheet: Sheet
  sourceRect?: Rect
  targetRect?: Rect
  preview?: ExportPreviewRow[]
  cycles: string[]
  timestamp: string
  title: string
  /** 这份核对单记录的是已应用的填充，还是尚未应用的试填 */
  applied: boolean
  /** 真正会写入/已写入的格数（不含越界、源空清空） */
  writtenCount: number
  /** 被跳过的越界格数 */
  skippedCount: number
}

const b = (s: string) => s.replace(/\|/g, '\\|')

/** 生成一份能独立核对的 Markdown：公式、结果、填充前后对照 */
export function buildExportMarkdown(input: ExportInput): string {
  const { sheet } = input
  const lines: string[] = []
  lines.push(`# 公式核对单 · ${input.title}`)
  lines.push('')
  lines.push(`生成时间：${input.timestamp}`)
  lines.push('')
  lines.push(
    input.applied
      ? '> 用法：这是已经应用的填充。遮住「填充后结果」一列，自己在纸上算一遍，再逐格对照。'
      : '> 用法：这是尚未应用的试填，所有结果都是预告。先自己在纸上算，再逐格对照。',
  )
  lines.push('')

  lines.push('## 一、表内现有公式与结果')
  lines.push('')
  lines.push('| 格子 | 原始输入 | 显示结果 | 用到的引用 |')
  lines.push('| --- | --- | --- | --- |')
  let formulaCount = 0
  for (const [k, cell] of sortedCells(sheet)) {
    if (!cell.ast && !cell.parseError) continue
    formulaCount++
    const refs = cell.ast ? collectRefs(cell.ast).map((r) => r.text).join('、') : '—'
    const shown = displayOf(cell)
    lines.push(`| ${k} | ${b(cell.raw)} | ${b(shown)} | ${b(refs || '—')} |`)
  }
  if (formulaCount === 0) lines.push('| （没有公式） | | | |')
  lines.push('')

  if (input.sourceRect && input.targetRect) {
    lines.push('## 二、这次填充')
    lines.push('')
    lines.push(`- 源区域：${rectName(input.sourceRect)}`)
    lines.push(`- 目标区域：${rectName(input.targetRect)}`)
    lines.push(
      input.applied ? `- 已写入 ${input.writtenCount} 格` : `- 若应用将写入 ${input.writtenCount} 格（尚未应用）`,
    )
    if (input.skippedCount > 0) lines.push(`- 有 ${input.skippedCount} 格因越过纸面边被跳过`)
    lines.push('')
    const afterCol = input.applied ? '填充后结果' : '预告结果'
    lines.push(
      `| 目标格 | 取自源格 | 偏移 | 填充前内容 | 填充前显示 | 填充后公式 | ${afterCol} | 备注 |`,
    )
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const p of input.preview ?? []) {
      const off = p.result === '越界'
      const afterFormula = off ? '（越界，不写入）' : p.formula || '（清空）'
      lines.push(
        `| ${p.key} | ${p.source} | 下 ${p.dr} 右 ${p.dc} | ${b(p.before || '（空）')} | ${b(
          p.beforeResult || '（空）',
        )} | ${b(afterFormula)} | ${b(off ? '—' : p.result || '（无）')} | ${b(p.note)} |`,
      )
    }
    lines.push('')
    lines.push('### 源公式逐个目标平移')
    lines.push('')
    lines.push('| 源公式 | 目标格 | 平移后公式 |')
    lines.push('| --- | --- | --- |')
    for (const row of sourceTranslationRows(sheet, input.sourceRect, input.targetRect)) {
      lines.push(`| ${b(row.raw)} | ${row.key} | ${b(row.formula)} |`)
    }
    lines.push('')
  } else {
    lines.push('## 二、这次填充')
    lines.push('')
    lines.push('还没有执行填充：先选中源格，用拖拽或键盘拖出目标区，再点「应用填充」。')
    lines.push('')
  }

  lines.push('## 三、环形引用')
  lines.push('')
  if (input.cycles.length === 0) lines.push('没有环形引用。')
  else for (const c of input.cycles) lines.push(`- ${c}`)
  lines.push('')
  return lines.join('\n')
}

function displayOf(cell: CellValue): string {
  if (cell.parseError) return `公式错（${cell.parseError}）`
  if (cell.cycleId !== undefined) return `循环引用 #${cell.cycleId}`
  if (cell.blockedByCycle) return '被环拖住'
  if (cell.evalError) return cell.evalError
  if (cell.value !== undefined) return formatNumber(cell.value)
  return '（空）'
}

function sortedCells(sheet: Sheet): [string, CellValue][] {
  return [...sheet.entries()].sort((a, c) => {
    const pa = /^([A-Z]+)([0-9]+)$/.exec(a[0])
    const pc = /^([A-Z]+)([0-9]+)$/.exec(c[0])
    if (!pa || !pc) return a[0].localeCompare(c[0])
    const r = Number(pa[2]) - Number(pc[2])
    if (r !== 0) return r
    const col = (s: string) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)
    return col(pa[1]) - col(pc[1])
  })
}

function sourceTranslationRows(
  sheet: Sheet,
  sourceRect: Rect,
  targetRect: Rect,
): { raw: string; key: string; formula: string }[] {
  const out: { raw: string; key: string; formula: string }[] = []
  for (const src of cellsInRect(sourceRect)) {
    const cell = sheet.get(addrName(src))
    if (!cell?.ast) continue
    for (const dst of cellsInRect(targetRect)) {
      if (
        dst.r >= sourceRect.r1 &&
        dst.r <= sourceRect.r2 &&
        dst.c >= sourceRect.c1 &&
        dst.c <= sourceRect.c2
      )
        continue
      try {
        const ast = translateAst(cell.ast, dst.r - src.r, dst.c - src.c)
        out.push({ raw: cell.raw, key: addrName(dst), formula: formulaText(ast) })
      } catch (e) {
        out.push({
          raw: cell.raw,
          key: addrName(dst),
          formula: e instanceof OutOfSheetError ? '越界，无法写入' : '无法平移',
        })
      }
    }
  }
  return out
}

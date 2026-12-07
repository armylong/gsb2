import type { CellValue } from './types'

export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return n > 0 ? '∞' : '-∞'
  if (Math.abs(n) >= 1e9) return n.toExponential(4)
  const rounded = Number(n.toFixed(6))
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

export function cellDisplay(cell: CellValue | undefined): string {
  if (!cell || cell.kind === 'empty') return ''
  if (cell.kind === 'text') return cell.raw
  if (cell.parseError) return '#公式错'
  if (cell.cycleId !== undefined) return `#循环${cell.cycleId}`
  if (cell.blockedByCycle) return '#受阻'
  if (cell.evalError) return '#错误'
  if (cell.value === undefined) return ''
  return formatNumber(cell.value)
}

export function cellLines(cell: CellValue | undefined, key: string): string[] {
  if (!cell || cell.kind === 'empty') return [`${key}：空单元格（按 0 计）`]
  if (cell.kind === 'number') return [`${key}：数字 ${formatNumber(cell.value ?? 0)}`]
  if (cell.kind === 'text') return [`${key}：文字「${cell.raw}」`]
  const lines = [`${key}：${cell.raw}`]
  if (cell.parseError) lines.push(`公式有误：${cell.parseError}`)
  if (cell.cycleId !== undefined) lines.push(`处在环形引用 #${cell.cycleId} 中，结果暂不可用`)
  if (cell.evalError) lines.push(`计算错误：${cell.evalError}`)
  if (cell.blockedByCycle) lines.push('依赖了环上的格子，暂时算不出结果')
  if (
    cell.value !== undefined &&
    !cell.parseError &&
    cell.cycleId === undefined &&
    !cell.evalError
  ) {
    lines.push(`结果：${formatNumber(cell.value)}`)
  }
  return lines
}

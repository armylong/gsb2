import type { DataCell, TableDef } from '../domain/types'
import { buildLayout } from '../domain/layout'

export interface CellSlot {
  key: string
  cell: DataCell
  row: number
  col: number
  rowSpan: number
  colSpan: number
}

/** 数据格按 (行, 列) 排序，键盘移动时按视觉位置走 */
export function cellSlots(table: TableDef): CellSlot[] {
  return table.cells
    .slice()
    .sort((a, b) => a.row - b.row || a.col - b.col)
    .map((cell) => ({
      key: cell.id,
      cell,
      row: cell.row,
      col: cell.col,
      rowSpan: cell.rowSpan,
      colSpan: cell.colSpan,
    }))
}

/** 从当前格朝某方向找最近的邻居，跳过被跨度覆盖的位置 */
export function neighborCell(
  table: TableDef,
  current: DataCell,
  direction: 'left' | 'right' | 'up' | 'down',
): DataCell | undefined {
  if (direction === 'left') {
    const target = current.col - 1
    if (target < 0) return undefined
    return table.cells.find((c) => c.col <= target && c.col + c.colSpan > target && c.row <= current.row && c.row + c.rowSpan > current.row)
  }
  if (direction === 'right') {
    const target = current.col + current.colSpan
    return table.cells.find((c) => c.col === target && c.row <= current.row && c.row + c.rowSpan > current.row)
  }
  if (direction === 'up') {
    const target = current.row - 1
    if (target < 0) return undefined
    return table.cells.find((c) => c.row <= target && c.row + c.rowSpan > target && c.col <= current.col && c.col + c.colSpan > current.col)
  }
  const target = current.row + current.rowSpan
  return table.cells.find((c) => c.row === target && c.col <= current.col && c.col + c.colSpan > current.col)
}

export function firstCell(table: TableDef): DataCell | undefined {
  return cellSlots(table)[0]?.cell
}

export function gridDimensions(table: TableDef) {
  const layout = buildLayout(table)
  return { rows: layout.totalRows, cols: layout.totalCols, headerRows: layout.headerRows, headerCols: layout.headerCols }
}

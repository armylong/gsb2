import type { DataCell, HeaderCell, TableDef } from './types'
import { maxLevel } from './tableUtils'

export interface Placement {
  kind: 'rowHeader' | 'colHeader' | 'data' | 'corner'
  row: number
  col: number
  rowSpan: number
  colSpan: number
  header?: HeaderCell
  cell?: DataCell
  text?: string
}

export interface GridLayout {
  /** 列表头层数（= 顶部表头行数） */
  headerRows: number
  /** 行表头层数（= 左侧表头列数） */
  headerCols: number
  totalRows: number
  totalCols: number
  placements: Placement[]
}

function hasChildren(headers: HeaderCell[], header: HeaderCell): boolean {
  return headers.some(
    (h) =>
      h.level === header.level + 1 &&
      h.start >= header.start &&
      h.start + h.span <= header.start + header.span,
  )
}

/**
 * 把结构化的表头与数据格映射到 HTML 表格网格。
 * 顶部 headerRows 行放列表头，左侧 headerCols 列放行表头；
 * 合并跨度变成 rowspan / colspan。没有下级表头的上级会一直延伸到表头区底部。
 */
export function buildLayout(table: TableDef): GridLayout {
  const headerRows = table.colHeaders.length
    ? maxLevel(table.colHeaders) + 1
    : Math.max(table.colLevelLabels.length, 1)
  const headerCols = table.rowHeaders.length
    ? maxLevel(table.rowHeaders) + 1
    : Math.max(table.rowLevelLabels.length, 1)
  const placements: Placement[] = []

  if (headerRows > 0 && headerCols > 0) {
    placements.push({
      kind: 'corner',
      row: 0,
      col: 0,
      rowSpan: headerRows,
      colSpan: headerCols,
      text: `${table.rowLevelLabels.join(' / ')} ↓ ／ → ${table.colLevelLabels.join(' / ')}`,
    })
  }

  for (const h of table.colHeaders) {
    placements.push({
      kind: 'colHeader',
      row: h.level,
      col: headerCols + h.start,
      rowSpan: hasChildren(table.colHeaders, h) ? 1 : headerRows - h.level,
      colSpan: h.span,
      header: h,
    })
  }

  for (const h of table.rowHeaders) {
    placements.push({
      kind: 'rowHeader',
      row: headerRows + h.start,
      col: h.level,
      rowSpan: h.span,
      colSpan: hasChildren(table.rowHeaders, h) ? 1 : headerCols - h.level,
      header: h,
    })
  }

  for (const c of table.cells) {
    placements.push({
      kind: 'data',
      row: headerRows + c.row,
      col: headerCols + c.col,
      rowSpan: c.rowSpan,
      colSpan: c.colSpan,
      cell: c,
    })
  }

  return {
    headerRows,
    headerCols,
    totalRows: headerRows + table.rows.length,
    totalCols: headerCols + table.cols.length,
    placements,
  }
}

/** 定位一个数据格在网格中的起点（用于键盘移动） */
export function dataCellIndex(cell: DataCell): { row: number; col: number } {
  return { row: cell.row, col: cell.col }
}

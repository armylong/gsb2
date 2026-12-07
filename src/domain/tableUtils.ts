import type { Axis, DataCell, HeaderCell, TableDef } from './types'

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

export function cloneTable(table: TableDef): TableDef {
  return JSON.parse(JSON.stringify(table)) as TableDef
}

export function axisLeaves(table: TableDef, axis: Axis): number {
  return axis === 'row' ? table.rows.length : table.cols.length
}

export function headersOf(table: TableDef, axis: Axis): HeaderCell[] {
  return axis === 'row' ? table.rowHeaders : table.colHeaders
}

export function findHeader(table: TableDef, id: string): HeaderCell | undefined {
  return [...table.rowHeaders, ...table.colHeaders].find((h) => h.id === id)
}

export function findCell(table: TableDef, id: string): DataCell | undefined {
  return table.cells.find((c) => c.id === id)
}

export function headerRange(h: HeaderCell): { start: number; end: number } {
  return { start: h.start, end: h.start + h.span }
}

export function cellRange(cell: DataCell, axis: Axis): { start: number; end: number } {
  return axis === 'row'
    ? { start: cell.row, end: cell.row + cell.rowSpan }
    : { start: cell.col, end: cell.col + cell.colSpan }
}

export function rangesIntersect(
  a: { start: number; end: number },
  b: { start: number; end: number },
): boolean {
  return a.start < b.end && b.start < a.end
}

/** 同一轴上包住该表头的上一层表头（最内层者） */
export function parentOf(table: TableDef, header: HeaderCell): HeaderCell | undefined {
  if (header.level === 0) return undefined
  const candidates = headersOf(table, header.axis)
    .filter(
      (h) =>
        h.level === header.level - 1 &&
        h.start <= header.start &&
        h.start + h.span >= header.start + header.span,
    )
    .sort((a, b) => a.span - b.span)
  return candidates[0]
}

export function maxLevel(headers: HeaderCell[]): number {
  return headers.reduce((m, h) => Math.max(m, h.level), 0)
}

export function describeHeader(table: TableDef, header: HeaderCell): string {
  const axisName = header.axis === 'row' ? '行表头' : '列表头'
  const unit = header.axis === 'row' ? '行' : '列'
  const from = header.start + 1
  const to = header.start + header.span
  const parent = parentOf(table, header)
  const parentText = parent ? `，上级「${parent.text}」` : header.level === 0 ? '，没有上级' : '，上级缺失'
  return `${axisName} · 第 ${header.level + 1} 层 · 覆盖第 ${from}–${to} ${unit}${parentText}`
}

export function locationOf(header: HeaderCell): string {
  const unit = header.axis === 'row' ? '行' : '列'
  return `第 ${header.level + 1} 层 / 第 ${header.start + 1}–${header.start + header.span} ${unit}`
}

/** 结构性校验：各层表头铺满、数据格铺满、id 唯一 */
export function validateTable(table: TableDef): string[] {
  const errors: string[] = []

  for (const axis of ['row', 'col'] as const) {
    const n = axisLeaves(table, axis)
    for (const reason of validateAxis(table, axis, n)) errors.push(reason)
  }

  const covered = new Map<string, string>()
  for (const cell of table.cells) {
    for (let r = cell.row; r < cell.row + cell.rowSpan; r += 1) {
      for (let c = cell.col; c < cell.col + cell.colSpan; c += 1) {
        const key = `${r}:${c}`
        if (covered.has(key)) errors.push(`数据格覆盖重叠：第 ${r + 1} 行第 ${c + 1} 列`)
        covered.set(key, cell.id)
      }
      if (cell.col + cell.colSpan > table.cols.length) {
        errors.push(`数据格「${cell.id}」超出列边界`)
      }
    }
    if (cell.row + cell.rowSpan > table.rows.length) {
      errors.push(`数据格「${cell.id}」超出行边界`)
    }
  }
  for (let r = 0; r < table.rows.length; r += 1) {
    for (let c = 0; c < table.cols.length; c += 1) {
      if (!covered.has(`${r}:${c}`)) errors.push(`第 ${r + 1} 行第 ${c + 1} 列没有数据格`)
    }
  }
  return errors
}

function validateAxis(table: TableDef, axis: Axis, n: number): string[] {
  const errors: string[] = []
  const headers = headersOf(table, axis)
  const levels = headers.length ? maxLevel(headers) : -1
  const ids = new Set<string>()
  for (const h of headers) {
    if (ids.has(h.id)) errors.push(`表头 id 重复：${h.id}`)
    ids.add(h.id)
  }
  for (let level = 0; level <= levels; level += 1) {
    const atLevel = headers.filter((h) => h.level === level).sort((a, b) => a.start - b.start)
    let cursor = 0
    for (const h of atLevel) {
      if (h.start !== cursor) {
        errors.push(
          `${axis === 'row' ? '行' : '列'}表头第 ${level + 1} 层在位置 ${cursor + 1} 处不连续（「${
            h.text
          }」从 ${h.start + 1} 开始）`,
        )
      }
      cursor = h.start + h.span
    }
    if (cursor !== n) {
      errors.push(`${axis === 'row' ? '行' : '列'}表头第 ${level + 1} 层覆盖到 ${cursor}，应为 ${n}`)
    }
  }
  return errors
}

interface Remapped {
  start: number
  span: number
}

function remapContiguous(
  start: number,
  span: number,
  newIndex: number[],
): Remapped | undefined {
  // 覆盖整个轴的数据格（例如全表合计）在换序后仍然是整行 / 整列，视为合法
  if (span === newIndex.length) return { start: 0, span }
  const positions: number[] = []
  for (let i = start; i < start + span; i += 1) positions.push(newIndex[i])
  const min = Math.min(...positions)
  const max = Math.max(...positions)
  if (max - min + 1 !== span) return undefined
  for (let i = 0; i < span; i += 1) {
    if (positions[i] !== min + i) return undefined
  }
  return { start: min, span }
}

/**
 * 把某一组列（或行）整体移到某个锚点之前。
 * anchorId 指定目标表头，移动后的块会落在该表头第一片叶子之前；为空表示移到末尾。
 */
export function moveAxisGroup(
  table: TableDef,
  axis: Axis,
  groupId: string,
  anchorId?: string,
): Result<TableDef> {
  const group = findHeader(table, groupId)
  if (!group) return { ok: false, error: `找不到要移动的标题：${groupId}` }
  if (group.axis !== axis) return { ok: false, error: `「${group.text}」不在指定轴上` }
  let anchorStart: number | undefined
  if (anchorId) {
    const anchor = findHeader(table, anchorId)
    if (!anchor) return { ok: false, error: `找不到目标位置标题：${anchorId}` }
    if (anchor.axis !== axis) return { ok: false, error: '目标标题不在同一轴上' }
    if (anchor.start >= group.start && anchor.start < group.start + group.span) {
      return { ok: false, error: '目标位置落在要移动的标题内部' }
    }
    anchorStart = anchor.start
  }

  const n = axisLeaves(table, axis)
  const block = Array.from({ length: group.span }, (_, i) => group.start + i)
  const remaining: number[] = []
  for (let i = 0; i < n; i += 1) if (i < group.start || i >= group.start + group.span) remaining.push(i)
  const insertAt = anchorStart === undefined ? remaining.length : remaining.filter((i) => i < anchorStart).length
  const order = [...remaining.slice(0, insertAt), ...block, ...remaining.slice(insertAt)]
  const newIndex = new Array<number>(n)
  order.forEach((oldIndex, newPos) => {
    newIndex[oldIndex] = newPos
  })

  const next = cloneTable(table)
  const headers = headersOf(next, axis)
  for (const h of headers) {
    const mapped = remapContiguous(h.start, h.span, newIndex)
    if (!mapped) {
      return {
        ok: false,
        error: `移动会拆散表头「${h.text}」（${locationOf(h)}），已取消`,
      }
    }
    h.start = mapped.start
  }
  headers.sort((a, b) => a.start - b.start || a.level - b.level)

  for (const cell of next.cells) {
    if (axis === 'row') {
      const mapped = remapContiguous(cell.row, cell.rowSpan, newIndex)
      if (!mapped) {
        return { ok: false, error: `移动会拆散数据格「${cell.id}」的行跨度，已取消` }
      }
      cell.row = mapped.start
    } else {
      const mapped = remapContiguous(cell.col, cell.colSpan, newIndex)
      if (!mapped) {
        return { ok: false, error: `移动会拆散数据格「${cell.id}」的列跨度，已取消` }
      }
      cell.col = mapped.start
    }
  }

  const structural = validateTable(next)
  if (structural.length) return { ok: false, error: structural[0] }
  return { ok: true, value: next }
}

export function mergeHeaders(
  table: TableDef,
  headerIds: string[],
  text: string,
): Result<TableDef> {
  const mergedText = text.trim()
  if (!mergedText) return { ok: false, error: '请填写合并后的标题文字' }
  if (headerIds.length < 2) return { ok: false, error: '至少选择两个表头才能合并' }
  const headers = headerIds.map((id) => findHeader(table, id))
  if (headers.some((h) => !h)) return { ok: false, error: '选中的表头不存在' }
  const list = headers as HeaderCell[]
  if (new Set(list.map((h) => h.axis)).size > 1) return { ok: false, error: '只能合并同一方向上的表头' }
  if (new Set(list.map((h) => h.level)).size > 1) return { ok: false, error: '只能合并同一层级的表头' }

  const axis = list[0].axis
  const level = list[0].level
  const sorted = [...list].sort((a, b) => a.start - b.start)
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].start !== sorted[i - 1].start + sorted[i - 1].span) {
      return { ok: false, error: `「${sorted[i - 1].text}」与「${sorted[i].text}」之间不连续或存在别的表头` }
    }
  }
  const parentIds = sorted.map((h) => parentOf(table, h)?.id ?? 'root')
  if (new Set(parentIds).size > 1) {
    return { ok: false, error: '选中的表头不属于同一个上级分组，不能合并' }
  }
  if (level > 0 && parentIds[0] === 'root') {
    return { ok: false, error: `第 ${level + 1} 层表头缺少上级，不能合并` }
  }

  const next = cloneTable(table)
  const axisHeaders = headersOf(next, axis)
  const targetIds = new Set(sorted.map((h) => h.id))
  const originals = axisHeaders.filter((h) => targetIds.has(h.id)).map((h) => JSON.parse(JSON.stringify(h)) as HeaderCell)
  const start = sorted[0].start
  const span = sorted.reduce((sum, h) => sum + h.span, 0)

  let suffix = 1
  let newId = `h-merged-${suffix}`
  while (findHeader(next, newId)) {
    suffix += 1
    newId = `h-merged-${suffix}`
  }
  const merged: HeaderCell = {
    id: newId,
    axis,
    level,
    text: mergedText,
    start,
    span,
    mergedFrom: originals,
  }
  const remaining = next[axis === 'row' ? 'rowHeaders' : 'colHeaders'].filter((h) => !targetIds.has(h.id))
  remaining.push(merged)
  remaining.sort((a, b) => a.start - b.start || a.level - b.level)
  next[axis === 'row' ? 'rowHeaders' : 'colHeaders'] = remaining

  const structural = validateTable(next)
  if (structural.length) return { ok: false, error: structural[0] }
  return { ok: true, value: next }
}

export function splitHeader(table: TableDef, headerId: string): Result<TableDef> {
  const header = findHeader(table, headerId)
  if (!header) return { ok: false, error: `找不到标题：${headerId}` }
  if (!header.mergedFrom || header.mergedFrom.length === 0) {
    return { ok: false, error: `「${header.text}」不是合并出来的表头，无法拆回` }
  }
  const children = header.mergedFrom.map((h) => JSON.parse(JSON.stringify(h)) as HeaderCell)
  const spanSum = children.reduce((sum, h) => sum + h.span, 0)
  if (spanSum !== header.span) {
    return {
      ok: false,
      error: `合并头「${header.text}」跨度 ${header.span}，子标题合计 ${spanSum}，无法拆回`,
    }
  }
  if (children.some((h) => findHeader(table, h.id))) {
    return { ok: false, error: '拆回会产生重复的表头 id' }
  }

  const next = cloneTable(table)
  const key = header.axis === 'row' ? 'rowHeaders' : 'colHeaders'
  const rest = next[key].filter((h) => h.id !== header.id)
  let cursor = header.start
  for (const child of children) {
    child.start = cursor
    cursor += child.span
    rest.push(child)
  }
  rest.sort((a, b) => a.start - b.start || a.level - b.level)
  next[key] = rest

  const structural = validateTable(next)
  if (structural.length) return { ok: false, error: structural[0] }
  return { ok: true, value: next }
}

export function setBinding(
  table: TableDef,
  cellId: string,
  refs: { headerId: string }[],
): TableDef {
  const next = cloneTable(table)
  next.bindings[cellId] = refs
  return next
}

import type {
  Axis,
  BindingIssue,
  CellDiff,
  CellMatchKind,
  DataCell,
  ExplicitRef,
  ExplicitResolution,
  HeaderCell,
  IssueCode,
  RelationChange,
  RelationSnapshotEntry,
  TableDef,
  TableDiff,
} from './types'
import { cellRange, findCell, findHeader, headersOf, maxLevel, rangesIntersect } from './tableUtils'

function headersCovering(table: TableDef, axis: Axis, cell: DataCell): HeaderCell[] {
  const range = cellRange(cell, axis)
  return headersOf(table, axis)
    .filter((h) => rangesIntersect({ start: h.start, end: h.start + h.span }, range))
    .sort((a, b) => a.level - b.level || a.start - b.start)
}

export function inferredHeaders(table: TableDef, cell: DataCell, axis: Axis): HeaderCell[] {
  return headersCovering(table, axis, cell)
}

export function inferredIsAmbiguous(table: TableDef, cell: DataCell, axis: Axis): boolean {
  const covering = headersCovering(table, axis, cell)
  if (!covering.length) return false
  const deepest = maxLevel(covering)
  const atDeepest = covering.filter((h) => h.level === deepest)
  return atDeepest.length > 1
}

function resolveRefs(table: TableDef, cell: DataCell, refs: ExplicitRef[]): ExplicitResolution[] {
  const seen = new Map<string, number>()
  for (const ref of refs) seen.set(ref.headerId, (seen.get(ref.headerId) ?? 0) + 1)

  return refs.map((ref, refIndex) => {
    const header = findHeader(table, ref.headerId)
    if (!header) {
      const targetCell = findCell(table, ref.headerId)
      if (targetCell) {
        return {
          ref,
          refIndex,
          status: 'data-cell' as const,
          targetCell,
          message: `引用「${ref.headerId}」指向的是数据格（${targetCell.value}），不是标题`,
        }
      }
      return {
        ref,
        refIndex,
        status: 'missing' as const,
        message: `引用「${ref.headerId}」在原表中找不到对应标题`,
      }
    }
    if ((seen.get(ref.headerId) ?? 0) > 1) {
      return {
        ref,
        refIndex,
        status: 'duplicate' as const,
        header,
        message: `标题「${header.text}」在本格被重复引用 ${seen.get(ref.headerId)} 次`,
      }
    }
    if (!rangesIntersect({ start: header.start, end: header.start + header.span }, cellRange(cell, header.axis))) {
      return {
        ref,
        refIndex,
        status: 'out-of-range' as const,
        header,
        message: `标题「${header.text}」${
          header.axis === 'row' ? '所在行' : '所在列'
        }范围与本格不相邻，显式引用已失效`,
      }
    }
    return {
      ref,
      refIndex,
      status: 'ok' as const,
      header,
      message: `显式引用标题「${header.text}」`,
    }
  })
}

function uniqueByLevel(headers: HeaderCell[]): HeaderCell[] {
  return headers
    .slice()
    .sort((a, b) => a.level - b.level || a.start - b.start)
    .filter((h, i, arr) => arr.findIndex((x) => x.id === h.id) === i)
}

function readingPart(axis: Axis, headers: HeaderCell[]): string {
  const label = axis === 'row' ? '行' : '列'
  if (!headers.length) return `${label}标题缺失`
  return headers.map((h) => `${h.text}`).join(' / ')
}

export function readingFor(rowHeaders: HeaderCell[], colHeaders: HeaderCell[]): string {
  return `${readingPart('row', rowHeaders)} × ${readingPart('col', colHeaders)}`
}

export function analyzeCell(table: TableDef, cellId: string) {
  const cell = findCell(table, cellId)
  if (!cell) throw new Error(`数据格不存在：${cellId}`)
  const refs = table.bindings[cellId] ?? []
  const resolutions = resolveRefs(table, cell, refs)
  const valid = resolutions.filter((r) => r.status === 'ok' && r.header)

  const explicitRow = valid.filter((r) => r.header!.axis === 'row').map((r) => r.header!)
  const explicitCol = valid.filter((r) => r.header!.axis === 'col').map((r) => r.header!)
  // 该轴上是否尝试过显式指定（含无效引用），用于说明来源
  const requestedRow = refs.some((r) => findHeader(table, r.headerId)?.axis === 'row')
  const requestedCol = refs.some((r) => findHeader(table, r.headerId)?.axis === 'col')
  // 只有存在有效的显式标题时才覆盖推断；显式引用全部失效时回退到位置推断并保留告警
  const hasExplicitRow = explicitRow.length > 0
  const hasExplicitCol = explicitCol.length > 0

  const inferredRow = inferredHeaders(table, cell, 'row')
  const inferredCol = inferredHeaders(table, cell, 'col')

  const effectiveRow = hasExplicitRow ? uniqueByLevel(explicitRow) : uniqueByLevel(inferredRow)
  const effectiveCol = hasExplicitCol ? uniqueByLevel(explicitCol) : uniqueByLevel(inferredCol)

  const issues: BindingIssue[] = resolutions
    .filter((r): r is ExplicitResolution & { status: IssueCode } => r.status !== 'ok')
    .map((r) => ({ code: r.status, refId: r.ref.headerId, refIndex: r.refIndex, message: r.message }))

  const inferredAmbiguous =
    (!hasExplicitRow && inferredIsAmbiguous(table, cell, 'row')) ||
    (!hasExplicitCol && inferredIsAmbiguous(table, cell, 'col'))

  return {
    cell,
    inferredRow: uniqueByLevel(inferredRow),
    inferredCol: uniqueByLevel(inferredCol),
    explicitResolutions: resolutions,
    explicitRow,
    explicitCol,
    effectiveRow,
    effectiveCol,
    hasExplicit: refs.length > 0,
    hasExplicitRow,
    hasExplicitCol,
    requestedRow,
    requestedCol,
    reading: readingFor(effectiveRow, effectiveCol),
    issues,
    inferredAmbiguous,
    // 任何无法解析的显式引用，或未显式指定的轴上推断有歧义，都算关联无法解析
    broken: issues.length > 0 || inferredAmbiguous,
  }
}

export function cellReading(table: TableDef, cell: DataCell): string {
  return analyzeCell(table, cell.id).reading
}

/** 用于比对的关系快照：按数据格记录，标题按 axis+level+order 排序 */
export function relationSnapshot(table: TableDef, cell: DataCell): RelationSnapshotEntry[] {
  const analysis = analyzeCell(table, cell.id)
  const entries: RelationSnapshotEntry[] = []
  const push = (axis: Axis, headers: HeaderCell[]) => {
    headers.forEach((h, order) => {
      entries.push({ headerId: h.id, text: h.text, axis, level: h.level, start: h.start, order })
    })
  }
  push('row', analysis.effectiveRow)
  push('col', analysis.effectiveCol)
  return entries
}

function sameContent(a: DataCell, b: DataCell): boolean {
  return a.value === b.value && a.rowSpan === b.rowSpan && a.colSpan === b.colSpan
}

function diffRelations(
  before: RelationSnapshotEntry[],
  after: RelationSnapshotEntry[],
): { added: RelationChange[]; lost: RelationChange[]; reordered: RelationChange[] } {
  const beforeById = new Map(before.map((e) => [e.headerId, e]))
  const afterById = new Map(after.map((e) => [e.headerId, e]))
  const added: RelationChange[] = []
  const lost: RelationChange[] = []
  const reordered: RelationChange[] = []

  for (const e of after) {
    if (!beforeById.has(e.headerId)) {
      added.push({
        kind: 'added',
        headerId: e.headerId,
        text: e.text,
        axis: e.axis,
        level: e.level,
        toOrder: e.order,
        toStart: e.start,
        detail: `新增${e.axis === 'row' ? '行' : '列'}标题「${e.text}」（第 ${e.level + 1} 层）`,
      })
    }
  }
  for (const e of before) {
    if (!afterById.has(e.headerId)) {
      lost.push({
        kind: 'lost',
        headerId: e.headerId,
        text: e.text,
        axis: e.axis,
        level: e.level,
        fromOrder: e.order,
        fromStart: e.start,
        detail: `丢失${e.axis === 'row' ? '行' : '列'}标题「${e.text}」（第 ${e.level + 1} 层）`,
      })
    }
  }
  for (const e of after) {
    const prev = beforeById.get(e.headerId)
    if (!prev) continue
    if (prev.start !== e.start || prev.order !== e.order) {
      const reasons: string[] = []
      if (prev.start !== e.start) reasons.push(`位置由第 ${prev.start + 1} 起移到第 ${e.start + 1} 起`)
      if (prev.order !== e.order) reasons.push(`关系次序由第 ${prev.order + 1} 位变为第 ${e.order + 1} 位`)
      reordered.push({
        kind: 'reordered',
        headerId: e.headerId,
        text: e.text,
        axis: e.axis,
        level: e.level,
        fromStart: prev.start,
        toStart: e.start,
        fromOrder: prev.order,
        toOrder: e.order,
        detail: `换序标题「${e.text}」：${reasons.join('，')}`,
      })
    }
  }
  return { added, lost, reordered }
}

/**
 * 对照原表与当前表，按数据格列出标题关系变化。
 * 优先按 id 对应；id 对不上时按内容（值 + 跨度）对应移动过的格；其余算新增 / 删除。
 */
export function diffTables(original: TableDef, current: TableDef): TableDiff {
  const originalCells = original.cells
  const currentCells = current.cells
  const matchedOriginal = new Set<string>()
  const matchedCurrent = new Set<string>()
  const matchKind = new Map<string, { match: CellMatchKind; original?: DataCell; current: DataCell }>()

  for (const cur of currentCells) {
    const orig = originalCells.find((o) => o.id === cur.id)
    if (orig) {
      matchedOriginal.add(orig.id)
      matchedCurrent.add(cur.id)
      matchKind.set(cur.id, { match: 'id', original: orig, current: cur })
    }
  }
  for (const cur of currentCells) {
    if (matchKind.has(cur.id)) continue
    const orig = originalCells.find((o) => !matchedOriginal.has(o.id) && sameContent(o, cur))
    if (orig) {
      matchedOriginal.add(orig.id)
      matchedCurrent.add(cur.id)
      matchKind.set(cur.id, { match: 'content', original: orig, current: cur })
    }
  }

  const cells: CellDiff[] = []
  for (const [key, m] of matchKind) {
    const cur = m.current
    const orig = m.original
    if (!orig) continue
    const before = relationSnapshot(original, orig)
    const after = relationSnapshot(current, cur)
    const rel = diffRelations(before, after)
    const moved = orig.row !== cur.row || orig.col !== cur.col
    cells.push({
      key,
      match: m.match,
      originalCell: orig,
      currentCell: cur,
      originalReading: cellReading(original, orig),
      currentReading: cellReading(current, cur),
      ...rel,
      moved,
    })
  }

  const addedCells: CellDiff[] = currentCells
    .filter((c) => !matchedCurrent.has(c.id))
    .map((c) => ({
      key: c.id,
      match: 'new' as const,
      currentCell: c,
      currentReading: cellReading(current, c),
      added: [],
      lost: [],
      reordered: [],
      moved: false,
    }))

  const deletedCells: CellDiff[] = originalCells
    .filter((o) => !matchedOriginal.has(o.id))
    .map((o) => ({
      key: o.id,
      match: 'deleted' as const,
      originalCell: o,
      originalReading: cellReading(original, o),
      added: [],
      lost: [],
      reordered: [],
      moved: false,
    }))

  const changedCells = cells.filter(
    (d) => d.added.length > 0 || d.lost.length > 0 || d.reordered.length > 0 || d.moved,
  )
  return { cells, addedCells, deletedCells, changedCells }
}

/** 找出改动后失效的显式引用；只报原本有效的引用 */
export function invalidatedBindings(before: TableDef, after: TableDef) {
  const result: {
    cellId: string
    cellReading: string
    headerId: string
    headerText: string
  }[] = []
  for (const [cellId, refs] of Object.entries(before.bindings)) {
    if (!refs.length) continue
    const beforeCell = findCell(before, cellId)
    if (!beforeCell) continue
    const beforeAnalysis = analyzeCell(before, cellId)
    refs.forEach((ref, refIndex) => {
      const beforeHeader = findHeader(before, ref.headerId)
      if (!beforeHeader) return
      const b = beforeAnalysis.explicitResolutions.find((r) => r.refIndex === refIndex)
      if (!b || b.status !== 'ok') return
      const afterCell = findCell(after, cellId)
      const stillValid =
        afterCell !== undefined &&
        analyzeCell(after, afterCell.id).explicitResolutions.find((r) => r.refIndex === refIndex)?.status ===
          'ok'
      if (!stillValid) {
        result.push({
          cellId,
          cellReading: cellReading(before, beforeCell),
          headerId: ref.headerId,
          headerText: beforeHeader.text,
        })
      }
    })
  }
  return result
}

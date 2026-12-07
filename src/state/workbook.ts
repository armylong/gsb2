import { computed, nextTick, reactive, ref, shallowRef } from 'vue'
import type { Addr, CellValue, Sheet } from '../engine/types'
import { addrName } from '../engine/address'
import { parseCellRaw, recompute, type EvalReport } from '../engine/sheet'
import { History } from '../engine/history'
import {
  applyFill,
  cellsInRect,
  planFill,
  rectName,
  rectOf,
  simulateFill,
  type FillPlan,
  type Rect,
} from '../engine/fill'
import { SAMPLE_ENTRIES } from '../engine/sample'
import { buildExportMarkdown, type ExportPreviewRow } from '../engine/exportDoc'
import { cellDisplay } from '../engine/format'
import { formulaText, refOccurrences, setRefAnchor } from '../engine/formula'
import { ANCHOR_MODES, translatedInMode } from '../engine/modes'
import { expandRange } from '../engine/parser'

export type Direction = 'right' | 'down' | 'left' | 'up'

export interface EditingState {
  key: string
  draft: string
}

export interface AppliedFill {
  plan: FillPlan
  sourceRect: Rect
  targetRect: Rect
  rows: ExportPreviewRow[]
  time: string
}

export interface RefHighlight {
  /** 直接引用的单格 */
  cells: Set<string>
  /** 范围引用及其范围 */
  ranges: { rect: Rect; text: string }[]
  /** 范围覆盖的所有格 */
  rangeCells: Set<string>
}

export interface Notice {
  text: string
  tone: 'info' | 'warn' | 'good'
}

const EMPTY: CellValue = { kind: 'empty', raw: '' }

export function useWorkbook() {
  const sheet = shallowRef<Sheet>(new Map())
  const version = ref(0)
  const report = shallowRef<EvalReport>({ cycles: [], evaluated: 0 })
  const history = new History()
  const cursor = ref<Addr>({ r: 2, c: 4 })
  const anchor = ref<Addr>({ r: 2, c: 4 })
  const editing = ref<EditingState | null>(null)
  const selectedCycleId = ref<number | null>(null)
  const showFormulas = ref(false)
  const notice = ref<Notice | null>(null)
  const lastFill = ref<AppliedFill | null>(null)
  /** 固定方式复核当前查看的格子；折回多格源区时可逐个切换 */
  const reviewKey = ref<string | null>(null)
  /** 预览表里鼠标悬停的目标格，用来在网格上同步点亮 */
  const hoverTargetKey = ref<string | null>(null)

  const fill = reactive({
    active: false,
    source: null as Rect | null,
    target: null as Rect | null,
    grow: { right: 0, down: 0, left: 0, up: 0 },
    via: null as 'mouse' | 'keyboard' | null,
    dragging: false,
  })

  // History 是普通类，靠 version 触发 UI 更新
  const canUndo = computed(() => {
    void version.value
    return history.canUndo
  })
  const canRedo = computed(() => {
    void version.value
    return history.canRedo
  })
  const undoLabel = computed(() => {
    void version.value
    return history.undoLabel
  })
  const redoLabel = computed(() => {
    void version.value
    return history.redoLabel
  })

  const selection = computed<Rect>(() => rectOf(anchor.value, cursor.value))
  const singleCell = computed(
    () =>
      selection.value.r1 === selection.value.r2 && selection.value.c1 === selection.value.c2,
  )
  const selectedKey = computed(() => addrName(cursor.value))
  const reviewKeyResolved = computed(() => {
    void version.value
    const candidates = selectionFormulaCells.value
    if (reviewKey.value && candidates.includes(reviewKey.value)) return reviewKey.value
    if (candidates.includes(addrName(cursor.value))) return addrName(cursor.value)
    return candidates[0] ?? addrName(cursor.value)
  })
  const reviewCell = computed<CellValue>(() => {
    void version.value
    return sheet.value.get(reviewKeyResolved.value) ?? EMPTY
  })
  const selectionFormulaCells = computed<string[]>(() => {
    void version.value
    const out: string[] = []
    for (const a of cellsInRect(selection.value)) {
      const k = addrName(a)
      if (sheet.value.get(k)?.ast) out.push(k)
    }
    return out
  })

  const selectedCell = computed<CellValue>(() => {
    // sheet 是 shallowRef，Map 原地修改不会触发更新，靠 version 作依赖
    void version.value
    return sheet.value.get(selectedKey.value) ?? EMPTY
  })

  const preview = computed(() => {
    void version.value
    if (!fill.active || !fill.source || !fill.target) return null
    const plan = planFill(sheet.value, fill.source, fill.target)
    const sim = simulateFill(sheet.value, plan)
    return { plan, sim }
  })

  const refHighlight = computed<RefHighlight | null>(() => {
    void version.value
    const cell = selectedCell.value
    if (!cell.ast) return null
    const cells = new Set<string>()
    const ranges: { rect: Rect; text: string }[] = []
    const rangeCells = new Set<string>()
    for (const ref of refOccurrences(cell.ast).map((o) => o.ref)) {
      if (ref.kind === 'cell') {
        cells.add(addrName(ref.addr))
        continue
      }
      const rect = rectOf(ref.start, ref.end)
      ranges.push({ rect, text: ref.text })
      for (const a of expandRange(ref)) rangeCells.add(addrName(a))
    }
    return { cells, ranges, rangeCells }
  })

  const cycleCells = computed(() => {
    void version.value
    const set = new Set<string>()
    for (const c of report.value.cycles) for (const k of c.members) set.add(k)
    return set
  })

  const blockedCells = computed(() => {
    void version.value
    const set = new Set<string>()
    for (const [k, cell] of sheet.value) if (cell.blockedByCycle) set.add(k)
    return set
  })

  function touch(): void {
    version.value++
  }

  function recomputeNow(): void {
    report.value = recompute(sheet.value)
    touch()
  }

  function flash(text: string, tone: Notice['tone'] = 'info'): void {
    notice.value = { text, tone }
  }

  function clearNotice(): void {
    notice.value = null
  }

  function commitCell(a: Addr, raw: string, label?: string): void {
    const key = addrName(a)
    const before = sheet.value.get(key) ?? EMPTY
    const nextRaw = raw.trim()
    if (before.raw === nextRaw) {
      editing.value = null
      return
    }
    if (nextRaw === '') sheet.value.delete(key)
    else sheet.value.set(key, parseCellRaw(nextRaw))
    history.record(label ?? `修改 ${key}`, [
      { key, before: { ...before }, afterRaw: nextRaw },
    ])
    editing.value = null
    recomputeNow()
  }

  function clearSelection(): void {
    const entries: { key: string; before: CellValue; afterRaw: string }[] = []
    for (const a of cellsInRect(selection.value)) {
      const key = addrName(a)
      const before = sheet.value.get(key)
      if (before && before.raw !== '') {
        entries.push({ key, before: { ...before }, afterRaw: '' })
        sheet.value.delete(key)
      }
    }
    if (entries.length === 0) return
    history.record(`清除 ${rectName(selection.value)}`, entries)
    recomputeNow()
    flash(`已清除 ${entries.length} 格`, 'info')
  }

  function loadSample(): void {
    const next: Sheet = new Map()
    for (const e of SAMPLE_ENTRIES) next.set(e.key, parseCellRaw(e.raw))
    sheet.value = next
    history.clear()
    fill.active = false
    fill.source = fill.target = null
    lastFill.value = null
    selectedCycleId.value = null
    cursor.value = { r: 2, c: 4 }
    anchor.value = { r: 2, c: 4 }
    editing.value = null
    recomputeNow()
    flash('样例已载入。选中 D2，试试把右下角的填充柄向右拖一格。', 'good')
  }

  function clearAll(): void {
    sheet.value = new Map()
    history.clear()
    fill.active = false
    fill.source = fill.target = null
    lastFill.value = null
    selectedCycleId.value = null
    cursor.value = { r: 2, c: 4 }
    anchor.value = { r: 2, c: 4 }
    editing.value = null
    recomputeNow()
    flash('练习纸已清空', 'info')
  }

  function setCursor(a: Addr, extend = false): void {
    cursor.value = { ...a }
    if (!extend) anchor.value = { ...a }
    reviewKey.value = null
  }

  function moveCursor(dr: number, dc: number, extend = false): void {
    const next = {
      r: Math.min(26, Math.max(1, cursor.value.r + dr)),
      c: Math.min(12, Math.max(1, cursor.value.c + dc)),
    }
    setCursor(next, extend)
  }

  function startEdit(initial?: string): void {
    if (fill.active) return
    const key = selectedKey.value
    const raw = (sheet.value.get(key) ?? EMPTY).raw
    editing.value = {
      key,
      draft: initial !== undefined ? initial : raw,
    }
    nextTick(() => {
      const el = document.querySelector<HTMLInputElement>('#sheet-editor')
      if (el) {
        el.focus()
        const at = el.value.length
        el.setSelectionRange(at, at)
      }
    })
  }

  function cancelEdit(): void {
    editing.value = null
  }

  function commitEdit(navigate: 'none' | 'down' | 'right' | 'left' | 'up' = 'none'): void {
    const e = editing.value
    if (!e) return
    const target = parseAddr(e.key)
    editing.value = null
    // 必须写回“进入编辑的那一格”：用户可能已经点到别的格，光标不再等于它
    if (target) commitCell(target, e.draft)
    if (navigate === 'down') moveCursor(1, 0)
    if (navigate === 'up') moveCursor(-1, 0)
    if (navigate === 'right') moveCursor(0, 1)
    if (navigate === 'left') moveCursor(0, -1)
  }

  function beginKeyboardFill(direction: Direction): void {
    if (editing.value) return
    const source = rectOf(anchor.value, cursor.value)
    fill.active = true
    fill.via = 'keyboard'
    fill.source = source
    fill.grow = { right: 0, down: 0, left: 0, up: 0 }
    fill.grow[direction] = 1
    fill.target = targetFromGrow(source, fill.grow)
    flash(
      `已进入试填：目标 ${rectName(fill.target)}。方向键可向四个方向扩；Shift+方向键收回；换方向会同时扩另一边；Enter 应用，Esc 取消。`,
      'info',
    )
  }

  function targetFromGrow(
    source: Rect,
    grow: { right: number; down: number; left: number; up: number },
  ): Rect {
    return {
      r1: Math.max(1, source.r1 - grow.up),
      c1: Math.max(1, source.c1 - grow.left),
      r2: Math.min(26, source.r2 + grow.down),
      c2: Math.min(12, source.c2 + grow.right),
    }
  }

  function beginMouseFill(): void {
    if (editing.value) return
    editing.value = null
    fill.active = true
    fill.via = 'mouse'
    fill.dragging = true
    fill.source = rectOf(anchor.value, cursor.value)
    fill.grow = { right: 0, down: 0, left: 0, up: 0 }
    fill.target = { ...fill.source }
  }

  function updateFillHover(addr: Addr): void {
    if (!fill.active || !fill.source) return
    if (!fill.dragging && fill.via === 'mouse') return
    const src = fill.source
    // 填充柄在右下角，只向右、向下延伸
    fill.target = {
      r1: src.r1,
      c1: src.c1,
      r2: Math.max(src.r2, addr.r),
      c2: Math.max(src.c2, addr.c),
    }
  }

  function endMouseFill(): void {
    fill.dragging = false
    if (!fill.active) return
    if (!fill.target || rectArea(fill.target) === rectArea(fill.source!)) {
      fill.active = false
      fill.source = fill.target = null
      fill.via = null
    }
  }

  function adjustFill(direction: Direction, grow: boolean): void {
    if (!fill.active || !fill.source) return
    const g = fill.grow
    if (grow) g[direction] = Math.min(40, g[direction] + 1)
    else g[direction] = Math.max(0, g[direction] - 1)
    fill.target = targetFromGrow(fill.source, g)
  }

  function cancelFill(): void {
    if (!fill.active) return
    fill.active = false
    fill.dragging = false
    fill.source = null
    fill.target = null
    fill.via = null
    fill.grow = { right: 0, down: 0, left: 0, up: 0 }
    flash('已取消试填，没有写入任何格子', 'info')
  }

  function applyFillNow(): AppliedFill | null {
    const p = preview.value
    if (!p) return null
    if (p.plan.targets.length === 0) {
      flash('目标区没有新格子，先把目标拖离源区再应用', 'warn')
      return null
    }
    const beforeDisplay = new Map<string, string>()
    for (const t of p.plan.targets) {
      const c = sheet.value.get(t.key) ?? EMPTY
      beforeDisplay.set(t.key, cellDisplay(c))
    }
    const commit = applyFill(sheet.value, p.plan)
    if (commit.changes.length === 0) {
      flash('没有可写入的格子', 'warn')
      return null
    }
    history.record(
      `填充 ${rectName(p.plan.sourceRect)} → ${rectName(p.plan.targetRect)}`,
      commit.changes,
      {
        kind: 'fill',
        sourceRect: p.plan.sourceRect,
        targetRect: p.plan.targetRect,
        rows: p.plan.targets.map((t) => ({
          key: t.key,
          formula: t.formula,
          before: t.beforeRaw,
          result: p.sim.display.get(t.key) ?? '',
        })),
      },
    )
    recomputeNow()
    const afterDisplay = new Map<string, string>()
    for (const t of p.plan.targets) {
      afterDisplay.set(t.key, cellDisplay(sheet.value.get(t.key) ?? EMPTY))
    }
    const rows: ExportPreviewRow[] = p.plan.targets.map((t) => ({
      key: t.key,
      source: t.sourceKey,
      dr: t.dr,
      dc: t.dc,
      formula: t.formula,
      note: t.note,
      before: t.beforeRaw,
      beforeResult: beforeDisplay.get(t.key) ?? '',
      result: afterDisplay.get(t.key) ?? '',
    }))
    const applied: AppliedFill = {
      plan: p.plan,
      sourceRect: p.plan.sourceRect,
      targetRect: p.plan.targetRect,
      rows,
      time: new Date().toISOString(),
    }
    lastFill.value = applied
    const overwritten = commit.changes.filter((c) => c.before.kind !== 'empty').length
    fill.active = false
    fill.dragging = false
    fill.source = null
    fill.target = null
    fill.via = null
    fill.grow = { right: 0, down: 0, left: 0, up: 0 }
    const afterCycles = report.value.cycles.length
    if (afterCycles > 0 && p.plan.targets.some((t) => t.key && afterDisplay.get(t.key)?.includes('循环'))) {
      flash(
        `已填充 ${commit.changes.length} 格${overwritten ? `（替换了 ${overwritten} 格原内容）` : ''}。新增了环形引用，右侧红框就是环上的格子。`,
        'warn',
      )
    } else {
      flash(
        `已填充 ${commit.changes.length} 格${overwritten ? `（替换了 ${overwritten} 格原内容）` : ''}。按 ⌘/Ctrl+Z 可整次撤销。`,
        'good',
      )
    }
    return applied
  }

  function undo(): void {
    const tx = history.undo(sheet.value)
    if (!tx) {
      flash('没有可撤销的操作', 'warn')
      return
    }
    editing.value = null
    fill.active = false
    lastFill.value = null
    recomputeNow()
    flash(`已撤销「${tx.label}」，${tx.changes.length} 格恢复原样`, 'good')
  }

  function redo(): void {
    const tx = history.redo(sheet.value)
    if (!tx) {
      flash('没有可重做的操作', 'warn')
      return
    }
    editing.value = null
    lastFill.value = null
    recomputeNow()
    flash(`已重做「${tx.label}」`, 'good')
  }

  function toggleAnchor(index: number, which: 'row' | 'col'): void {
    const cell = reviewCell.value
    if (!cell.ast) return
    const occ = refOccurrences(cell.ast)[index]
    if (!occ) return
    const ref = occ.ref
    const absRow = ref.kind === 'cell' ? ref.absRow : ref.absStartRow
    const absCol = ref.kind === 'cell' ? ref.absCol : ref.absStartCol
    const next = setRefAnchor(
      cell.ast,
      index,
      which === 'row' ? !absRow : absRow,
      which === 'col' ? !absCol : absCol,
    )
    const target = parseAddr(reviewKeyResolved.value)
    if (!target) return
    commitCell(target, formulaText(next), `修改 ${reviewKeyResolved.value} 的固定方式`)
  }

  function setCycle(id: number | null): void {
    selectedCycleId.value = id
    if (id === null) return
    const c = report.value.cycles.find((x) => x.id === id)
    if (c && c.members.length) {
      const first = parseAddr(c.members[0])
      if (first) setCursor(first)
    }
  }

  /** 复核某个格子的固定方式时，让光标也落到它上面，保证公式栏、引用高亮和复核表指向同一格 */
  function chooseReview(key: string): void {
    const a = parseAddr(key)
    if (!a) return
    reviewKey.value = key
    cursor.value = a
  }

  function parseAddr(key: string): Addr | null {
    const m = /^([A-Z]+)([0-9]+)$/.exec(key)
    if (!m) return null
    let c = 0
    for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64
    return { r: Number(m[2]), c }
  }

  /** 折回上次填充的源区，便于逐一复核固定方式 */
  function selectLastFillSource(): void {
    if (!lastFill.value) {
      flash('还没有填充记录可折回', 'warn')
      return
    }
    const r = lastFill.value.sourceRect
    anchor.value = { r: r.r1, c: r.c1 }
    cursor.value = { r: r.r2, c: r.c2 }
    fill.active = false
    reviewKey.value = null
    flash(`已折回源区 ${rectName(r)}，右侧「固定方式复核」会按这个源格公式列出四种锁定结果。`, 'info')
  }

  /** 对整个选区里的每个公式格统一换成某种固定方式（只改引用，不动数值） */
  function applyModeToSelection(mode: 'relative' | 'row' | 'col' | 'both'): void {
    const entries: { key: string; before: CellValue; afterRaw: string }[] = []
    const flags =
      mode === 'relative'
        ? { absRow: false, absCol: false }
        : mode === 'row'
          ? { absRow: true, absCol: false }
          : mode === 'col'
            ? { absRow: false, absCol: true }
            : { absRow: true, absCol: true }
    for (const a of cellsInRect(selection.value)) {
      const key = addrName(a)
      const cell = sheet.value.get(key)
      if (!cell?.ast) continue
      let ast = cell.ast
      const count = refOccurrences(ast).length
      for (let i = 0; i < count; i++) ast = setRefAnchor(ast, i, flags.absRow, flags.absCol)
      const text = formulaText(ast)
      if (text !== cell.raw) {
        entries.push({ key, before: { ...cell }, afterRaw: text })
        sheet.value.set(key, parseCellRaw(text))
      }
    }
    if (entries.length === 0) {
      flash('选区里没有可改的公式', 'warn')
      return
    }
    history.record(`统一固定方式（${modeLabel(mode)}）`, entries)
    recomputeNow()
    flash(`已按「${modeLabel(mode)}」改写 ${entries.length} 个公式格`, 'good')
  }

  function modeLabel(mode: 'relative' | 'row' | 'col' | 'both'): string {
    return mode === 'relative'
      ? '都不锁'
      : mode === 'row'
        ? '锁行'
        : mode === 'col'
          ? '锁列'
          : '行列全锁'
  }

  function exportDoc(): { filename: string; content: string } {
    void version.value
    const p = preview.value
    let rows: ExportPreviewRow[] = []
    let sourceRect: Rect | undefined
    let targetRect: Rect | undefined
    if (lastFill.value) {
      rows = lastFill.value.rows
      sourceRect = lastFill.value.sourceRect
      targetRect = lastFill.value.targetRect
    } else if (p) {
      sourceRect = p.plan.sourceRect
      targetRect = p.plan.targetRect
      rows = p.plan.targets.map((t) => ({
        key: t.key,
        source: t.sourceKey,
        dr: t.dr,
        dc: t.dc,
        formula: t.formula,
        note: t.note,
        before: t.beforeRaw,
        beforeResult: cellDisplay(sheet.value.get(t.key) ?? EMPTY),
        result: p.sim.display.get(t.key) ?? '',
      }))
    }
    const now = new Date()
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
    const writtenCount = rows.filter((r) => r.result !== '越界' && r.formula !== '').length
    const skippedCount = rows.filter((r) => r.result === '越界').length
    const content = buildExportMarkdown({
      sheet: sheet.value,
      sourceRect,
      targetRect,
      preview: rows,
      cycles: report.value.cycles.map(
        (c) => `#${c.id}：${c.path.join(' → ')}（共 ${c.members.length} 格）`,
      ),
      timestamp: stamp,
      title: '填充与固定方式·试填核对',
      applied: !!lastFill.value,
      writtenCount,
      skippedCount,
    })
    const filename = `公式核对单-${stamp.replace(/[ :]/g, '-')}.md`
    return { filename, content }
  }

  function modeTableForSelected(): {
    mode: string
    sample: string
    hint: string
    right: string
    down: string
  }[] {
    void version.value
    void report.value
    const ast = reviewCell.value.ast
    if (!ast) return []
    return ANCHOR_MODES.map((m) => ({
      mode: m.label,
      sample: m.sample,
      hint: m.hint,
      right: translatedInMode(ast, m.mode, 0, 1).text,
      down: translatedInMode(ast, m.mode, 1, 0).text,
    }))
  }

  return {
    sheet,
    version,
    report,
    history,
    cursor,
    anchor,
    editing,
    selectedCycleId,
    showFormulas,
    notice,
    lastFill,
    fill,
    selection,
    singleCell,
    canUndo,
    canRedo,
    undoLabel,
    redoLabel,
    selectedKey,
    selectedCell,
    reviewKey,
    hoverTargetKey,
    chooseReview,
    reviewKeyResolved,
    reviewCell,
    selectionFormulaCells,
    preview,
    refHighlight,
    cycleCells,
    blockedCells,
    commitCell,
    clearSelection,
    loadSample,
    clearAll,
    setCursor,
    moveCursor,
    startEdit,
    cancelEdit,
    commitEdit,
    beginKeyboardFill,
    beginMouseFill,
    updateFillHover,
    endMouseFill,
    adjustFill,
    cancelFill,
    applyFillNow,
    flash,
    clearNotice,
    undo,
    redo,
    toggleAnchor,
    setCycle,
    selectLastFillSource,
    applyModeToSelection,
    exportDoc,
    modeTableForSelected,
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function rectArea(r: Rect): number {
  return (r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1)
}

import { computed, reactive, ref, watch } from 'vue'
import { build, cellAtConsumed, firstDivergence } from '../engine/engine'
import { getDoc } from '../engine/samples'
import type {
  Cell,
  ExpandedRow,
  KnitProgress,
  PatternDoc,
  Stitch,
  StitchKind,
  TrialEdit,
  WalkerPosition,
} from '../engine/types'
import { stitch } from '../engine/stitch'

export interface DraftEdit {
  rowId: string
  repeat: number
  motif: Stitch[]
}

export interface ReconfirmSpot {
  rowIndex: number
  cell: Cell | null
  reason: string
}

const PROGRESS_KEY = (id: string): string => `kw:progress:${id}`
const EDITS_KEY = (id: string): string => `kw:edits:${id}`
const DOC_KEY = 'kw:doc-id'

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* 隐私模式等场景忽略持久化失败 */
  }
}

export function useStore() {
  const docId = ref<string>(localStorage.getItem(DOC_KEY) ?? 'flat-demo')
  const doc = computed<PatternDoc>(() => getDoc(docId.value))

  /** 已采用的试改(工作稿相对原稿的差异) */
  const committedEdits = ref<TrialEdit[]>(load(EDITS_KEY(docId.value), []))
  /** 采用前的快照栈, 用于撤回 */
  const undoStack = ref<TrialEdit[][]>([])
  /** 正在试用、尚未采用的修改(reactive 以追踪 motif 数组的就地增删改) */
  const draft = reactive<DraftEdit>({ rowId: '', repeat: 1, motif: [] })
  const hasDraft = ref(false)
  /** 试改期间回看原稿 */
  const viewOriginal = ref(false)

  const progress = ref<KnitProgress>(
    load(PROGRESS_KEY(docId.value), { rowIndex: -1, consumed: 0 }),
  )

  const walker = reactive<WalkerPosition>({ rowIndex: 0, consumed: 0 })

  /** 原稿展开(永远不带任何修改) */
  const originalBuild = computed(() => build(doc.value, []))

  /**
   * 工作稿展开(已采用 + 正在试的)。
   * 显式读取 draft.repeat / draft.motif 等字段, reactive 对象内部
   * 增删改才能被这个 computed 追踪到(只持有 draft 引用不会触发重算)。
   */
  const workingEdits = computed<TrialEdit[]>(() => {
    if (!hasDraft.value) return committedEdits.value
    const snapshot: TrialEdit = {
      rowId: draft.rowId,
      repeat: draft.repeat,
      motif: draft.motif.map((x) => ({ ...x })),
    }
    const rest = committedEdits.value.filter((e) => e.rowId !== draft.rowId)
    return [...rest, snapshot]
  })

  function workingMotif(rowId: string): Stitch[] {
    const edit = workingEdits.value.find((e) => e.rowId === rowId)
    const source = doc.value.rows.find((r) => r.id === rowId)
    if (!source) return []
    return edit?.motif ?? source.motif
  }

  const workingBuild = computed(() => build(doc.value, workingEdits.value))
  /** 界面当前展示的展开结果 */
  const displayedBuild = computed(() =>
    hasDraft.value && viewOriginal.value ? originalBuild.value : workingBuild.value,
  )

  const rows = computed<ExpandedRow[]>(() => displayedBuild.value.rows)
  const currentRow = computed<ExpandedRow | undefined>(
    () => rows.value[walker.rowIndex],
  )
  const currentCell = computed<Cell | null>(() =>
    currentRow.value ? cellAtConsumed(currentRow.value, walker.consumed) : null,
  )

  /** 工作稿与原稿从第几行开始针数不一样 */
  const divergenceRow = computed(() =>
    firstDivergence(originalBuild.value.rows, workingBuild.value.rows),
  )
  const hasEdits = computed(() => workingEdits.value.length > 0)

  /** 进度之前(含进度所在行)第一个因修改而需要重新确认的位置 */
  const reconfirm = computed<ReconfirmSpot | null>(() => {
    if (!hasEdits.value || progress.value.rowIndex < 0) return null
    const oldRows = originalBuild.value.rows
    const newRows = workingBuild.value.rows
    for (let i = 0; i <= progress.value.rowIndex; i++) {
      const a = oldRows[i]
      const b = newRows[i]
      if (!a || !b) continue
      const rowChanged =
        a.before !== b.before ||
        a.after !== b.after ||
        a.needed !== b.needed ||
        a.cells.length !== b.cells.length ||
        a.cells.some(
          (c, j) =>
            c.stitch.kind !== b.cells[j].stitch.kind ||
            c.consumeStart !== b.cells[j].consumeStart,
        )
      if (rowChanged) {
        let firstCell: Cell | null = null
        for (let j = 0; j < Math.min(a.cells.length, b.cells.length); j++) {
          if (
            a.cells[j].stitch.kind !== b.cells[j].stitch.kind ||
            a.cells[j].consumeStart !== b.cells[j].consumeStart
          ) {
            firstCell = b.cells[j]
            break
          }
        }
        return {
          rowIndex: i,
          cell: firstCell ?? b.cells[0] ?? null,
          reason:
            a.before !== b.before || a.needed !== b.needed
              ? '这一行的行前针数或用针量变了'
              : '这一行的记号或针位变了',
        }
      }
    }
    return null
  })

  function switchDoc(id: string): void {
    docId.value = id
    committedEdits.value = load(EDITS_KEY(id), [])
    undoStack.value = []
    hasDraft.value = false
    viewOriginal.value = false
    progress.value = load(PROGRESS_KEY(id), { rowIndex: -1, consumed: 0 })
    walker.rowIndex = 0
    walker.consumed = 0
    localStorage.setItem(DOC_KEY, id)
  }

  function clampWalker(): void {
    const max = rows.value.length - 1
    if (walker.rowIndex > max) walker.rowIndex = max
    const row = rows.value[walker.rowIndex]
    if (row && walker.consumed > row.needed) walker.consumed = row.needed
    if (walker.consumed < 0) walker.consumed = 0
  }

  function gotoRow(rowIndex: number): void {
    walker.rowIndex = Math.max(0, Math.min(rowIndex, rows.value.length - 1))
    walker.consumed = 0
  }

  function gotoCell(cell: Cell): void {
    walker.rowIndex = cell.rowIndex
    // 落到该格被吃的第一针上
    const row = rows.value[cell.rowIndex]
    const before = row.cells
      .filter((c) => c.visualIndex < cell.visualIndex)
      .reduce((s, c) => s + c.stitch.consumes, 0)
    walker.consumed = before
  }

  /**
   * 按「针」推进而不是按格跳: 两针并一针要连吃两针,
   * 每点一下走一针, 第二针仍停在同一格, 能看到并针的中间态。
   */
  function stepCell(delta: number): void {
    const row = currentRow.value
    if (!row) return
    if (delta > 0) {
      if (walker.consumed >= row.needed) {
        if (walker.rowIndex < rows.value.length - 1) gotoRow(walker.rowIndex + 1)
        return
      }
      walker.consumed = Math.min(walker.consumed + 1, row.needed)
    } else {
      if (walker.consumed <= 0) {
        if (walker.rowIndex > 0) {
          const prev = rows.value[walker.rowIndex - 1]
          walker.rowIndex -= 1
          walker.consumed = prev.needed
        }
        return
      }
      walker.consumed -= 1
    }
  }

  function stepRow(delta: number): void {
    gotoRow(walker.rowIndex + delta)
  }

  /** 把走行器当前位置记为织作进度(同步落盘, 新 store 立刻读得到) */
  function markProgress(): void {
    progress.value = { rowIndex: walker.rowIndex, consumed: walker.consumed }
    save(PROGRESS_KEY(docId.value), progress.value)
  }

  function clearProgress(): void {
    progress.value = { rowIndex: -1, consumed: 0 }
    save(PROGRESS_KEY(docId.value), progress.value)
  }

  /** 试改: 以工作稿当前行为草稿起点 */
  function startTrial(rowId: string): void {
    if (!doc.value.rows.some((r) => r.id === rowId)) return
    const er = workingBuild.value.rows.find((r) => r.source.id === rowId)
    if (!er) return
    draft.rowId = rowId
    draft.repeat = er.repeat
    draft.motif = workingMotif(rowId).map((s) => ({ ...s }))
    hasDraft.value = true
    viewOriginal.value = false
  }

  function discardTrial(): void {
    hasDraft.value = false
    viewOriginal.value = false
    draft.rowId = ''
    draft.motif = []
  }

  function adoptTrial(): void {
    if (!hasDraft.value) return
    undoStack.value.push(JSON.parse(JSON.stringify(committedEdits.value)) as TrialEdit[])
    const rest = committedEdits.value.filter((e) => e.rowId !== draft.rowId)
    committedEdits.value = [
      ...rest,
      {
        rowId: draft.rowId,
        repeat: draft.repeat,
        motif: draft.motif.map((s) => ({ ...s })),
      },
    ]
    save(EDITS_KEY(docId.value), committedEdits.value)
    hasDraft.value = false
    viewOriginal.value = false
    clampWalker()
  }

  function undoAdopt(): void {
    const prev = undoStack.value.pop()
    if (prev) {
      committedEdits.value = prev
      save(EDITS_KEY(docId.value), committedEdits.value)
    }
    clampWalker()
  }

  function resetAll(): void {
    committedEdits.value = []
    undoStack.value = []
    hasDraft.value = false
    viewOriginal.value = false
    save(EDITS_KEY(docId.value), committedEdits.value)
  }

  /** 草稿记号编辑 */
  function draftSetKind(index: number, kind: StitchKind): void {
    if (!hasDraft.value) return
    // 替换数组元素以保证响应式追踪
    draft.motif.splice(index, 1, stitch(kind))
  }
  function draftAddStitch(kind: StitchKind = 'K'): void {
    if (hasDraft.value) draft.motif.push(stitch(kind))
  }
  function draftRemoveStitch(index: number): void {
    if (hasDraft.value && draft.motif.length > 1) draft.motif.splice(index, 1)
  }

  watch(displayedBuild, clampWalker)

  return {
    doc,
    docId,
    // 展开结果
    originalBuild,
    workingBuild,
    displayedBuild,
    rows,
    currentRow,
    currentCell,
    divergenceRow,
    hasEdits,
    reconfirm,
    // 试改
    committedEdits,
    workingEdits,
    undoStack,
    draft,
    hasDraft,
    viewOriginal,
    startTrial,
    discardTrial,
    adoptTrial,
    undoAdopt,
    resetAll,
    draftSetKind,
    draftAddStitch,
    draftRemoveStitch,
    workingMotif,
    // 走行
    walker,
    gotoRow,
    gotoCell,
    stepCell,
    stepRow,
    // 进度
    progress,
    markProgress,
    clearProgress,
    // 文档
    switchDoc,
  }
}

export type Store = ReturnType<typeof useStore>

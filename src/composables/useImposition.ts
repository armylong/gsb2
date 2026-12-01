import { computed, reactive, ref } from 'vue'
import {
  autoSplitPoints,
  impose,
  locatePage,
  locateSlot,
  type BlankMode,
  type Booklet,
  type FlipStyle,
  type ImpositionOptions,
  type PageLocation,
  type ReadingDirection,
  type Sheet,
} from '../imposition/engine'

/** 打印范围：一张纸的某一面，或整册的全部纸面 */
export type PrintScope =
  | { kind: 'sheet'; bookNo: number; sheetNo: number }
  | { kind: 'booklet'; bookNo: number }
  | null

export interface PrintItem {
  bookNo: number
  sheetNo: number
  side: 'front' | 'back'
}

export interface PreviewState {
  pendingCuts: number[]
  /** 应用该预览后受影响的册号 */
  affectedBookNos: number[]
}

const state = reactive({
  pageCount: 8,
  direction: 'ltr' as ReadingDirection,
  blankMode: 'tail' as BlankMode,
  flip: 'longEdge' as FlipStyle,
  /** 单册最大张数 */
  maxSheets: 4,
  /** 已提交的拆分点（切点 = 该点之前最后一个真实页号）；空数组表示自动拆分 */
  manualCuts: null as number[] | null,
  preview: null as PreviewState | null,
  selectedPage: 1 as number | null,
  printScope: null as PrintScope,
})

/** 拆分快照：manual=null 表示自动拆分态，否则为手工切点 */
interface CutsSnapshot {
  manual: number[] | null
}

/** 已提交拆分快照的历史，用于撤回 */
const cutsHistory = ref<CutsSnapshot[]>([])
const pulseSignatures = ref<string[]>([])
let pulseTimer: ReturnType<typeof setTimeout> | null = null

const options = computed<ImpositionOptions>(() => ({
  pageCount: state.pageCount,
  direction: state.direction,
  blankMode: state.blankMode,
  flip: state.flip,
}))

const effectiveCuts = computed<number[]>(() => {
  if (state.manualCuts === null) {
    return autoSplitPoints(state.pageCount, state.maxSheets)
  }
  return state.manualCuts
})

const result = computed(() => impose(options.value, effectiveCuts.value))

/** 预览拆分点对应的“影子拼版”，未应用时与正式结果并列展示受影响纸张 */
const previewResult = computed(() =>
  state.preview ? impose(options.value, state.preview.pendingCuts) : null,
)

const selectedLocation = computed<PageLocation | null>(() => {
  if (state.selectedPage === null) return null
  return locatePage(result.value, state.selectedPage)
})

function pulse(signatures: string[]) {
  pulseSignatures.value = signatures
  if (pulseTimer) clearTimeout(pulseTimer)
  pulseTimer = setTimeout(() => {
    pulseSignatures.value = []
  }, 2600)
}

function signaturesOfBooklets(booklets: Booklet[]): string[] {
  return booklets.flatMap((b) => b.sheets.map((s) => `${b.bookNo}-${s.sheetNo}`))
}

/** 对比当前与预览结果，返回册数/内容发生变化的册号（以当前结果编号为准） */
function diffAffectedBookNos(): number[] {
  if (!state.preview) return []
  const current = result.value.booklets.map((b) => ({
    no: b.bookNo,
    pages: b.realPages.join(','),
  }))
  const pending = previewResult.value!.booklets.map((b) => b.realPages.join(','))
  return current
    .filter((c) => !pending.includes(c.pages))
    .map((c) => c.no)
}

function startPreview(cuts: number[]) {
  const valid = [...new Set(cuts)].filter((c) => c >= 1 && c < state.pageCount).sort((a, b) => a - b)
  state.preview = {
    pendingCuts: valid,
    affectedBookNos: [],
  }
  state.preview.affectedBookNos = diffAffectedBookNos()
  pulse(signaturesOfBooklets(result.value.booklets.filter((b) => state.preview!.affectedBookNos.includes(b.bookNo))))
}

export function useImpositionStore() {
  function setPageCount(n: number) {
    const clamped = Math.max(1, Math.min(96, Math.round(n) || 1))
    state.pageCount = clamped
    state.manualCuts = null
    cutsHistory.value = []
    state.preview = null
    if (state.selectedPage !== null && state.selectedPage > clamped) {
      state.selectedPage = clamped
    }
  }

  function setDirection(d: ReadingDirection) {
    state.direction = d
  }
  function setBlankMode(m: BlankMode) {
    state.blankMode = m
  }
  function setFlip(f: FlipStyle) {
    state.flip = f
  }

  function setMaxSheets(n: number) {
    state.maxSheets = Math.max(1, Math.round(n) || 1)
    state.manualCuts = null
    cutsHistory.value = []
    state.preview = null
  }

  /** 在某真实页之后插入/移除切点，进入待应用预览 */
  function toggleCutPreview(afterPage: number) {
    const baseCuts = effectiveCuts.value
    const next = baseCuts.includes(afterPage)
      ? baseCuts.filter((c) => c !== afterPage)
      : [...baseCuts, afterPage]
    startPreview(next)
  }

  function applyPreview() {
    if (!state.preview) return
    // 保留进入手工拆分前的模式（自动态或上一组手工切点），撤回可回到原处
    cutsHistory.value.push({ manual: state.manualCuts })
    state.manualCuts = state.preview.pendingCuts
    const pending = state.preview.pendingCuts
    state.preview = null
    // 应用后高亮新结果中受影响的纸
    const newResult = impose(options.value, pending)
    const oldGroups = result.value.booklets.map((b) => b.realPages.join(','))
    const affected = newResult.booklets
      .filter((b) => !oldGroups.includes(b.realPages.join(',')))
      .map((b) => b.bookNo)
    pulse(signaturesOfBooklets(newResult.booklets.filter((b) => affected.includes(b.bookNo))))
  }

  function discardPreview() {
    state.preview = null
  }

  function undoCuts() {
    const prev = cutsHistory.value.pop()
    if (prev === undefined) return
    const before = result.value.booklets.map((b) => b.realPages.join(','))
    state.manualCuts = prev.manual
    state.preview = null
    const cuts =
      prev.manual === null
        ? autoSplitPoints(state.pageCount, state.maxSheets)
        : prev.manual
    const after = impose(options.value, cuts)
    const affected = after.booklets
      .filter((b) => !before.includes(b.realPages.join(',')))
      .map((b) => b.bookNo)
    pulse(signaturesOfBooklets(after.booklets.filter((b) => affected.includes(b.bookNo))))
  }

  function resetToAuto() {
    if (state.manualCuts === null) return
    cutsHistory.value.push({ manual: state.manualCuts })
    state.manualCuts = null
    state.preview = null
  }

  function selectPage(page: number | null) {
    state.selectedPage = page
  }

  /** 点击空白格时可按补齐位反查（当前 UI 空白格不可选，仅保留能力） */
  function locationOfPadded(paddedIndex: number): PageLocation | null {
    return locateSlot(result.value, paddedIndex)
  }

  function isPulsing(bookNo: number, sheetNo: number) {
    return pulseSignatures.value.includes(`${bookNo}-${sheetNo}`)
  }

  function requestPrint(scope: Exclude<PrintScope, null>) {
    state.printScope = scope
  }

  function clearPrint() {
    state.printScope = null
  }

  const printItems = computed<PrintItem[]>(() => {
    const scope = state.printScope
    if (!scope) return []
    const pick = (b: Booklet) =>
      b.sheets.flatMap((s) => [
        { bookNo: b.bookNo, sheetNo: s.sheetNo, side: 'front' as const },
        { bookNo: b.bookNo, sheetNo: s.sheetNo, side: 'back' as const },
      ])
    if (scope.kind === 'booklet') {
      const b = result.value.booklets.find((x) => x.bookNo === scope.bookNo)
      return b ? pick(b) : []
    }
    const b = result.value.booklets.find((x) => x.bookNo === scope.bookNo)
    const s: Sheet | undefined = b?.sheets.find((x) => x.sheetNo === scope.sheetNo)
    if (!b || !s) return []
    return [
      { bookNo: b.bookNo, sheetNo: s.sheetNo, side: 'front' as const },
      { bookNo: b.bookNo, sheetNo: s.sheetNo, side: 'back' as const },
    ]
  })

  const canUndo = computed(() => cutsHistory.value.length > 0)
  const isAutoSplit = computed(() => state.manualCuts === null)

  return {
    state,
    options,
    result,
    previewResult,
    effectiveCuts,
    selectedLocation,
    printItems,
    canUndo,
    isAutoSplit,
    setPageCount,
    setDirection,
    setBlankMode,
    setFlip,
    setMaxSheets,
    toggleCutPreview,
    applyPreview,
    discardPreview,
    undoCuts,
    resetToAuto,
    selectPage,
    locationOfPadded,
    isPulsing,
    requestPrint,
    clearPrint,
  }
}

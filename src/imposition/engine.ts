/**
 * 骑马钉（中缝订）小册子拼版领域模型与纯函数引擎。
 * 全部计算无副作用，便于单元测试与撤回/预览。
 */

/** 阅读 / 翻页方向：ltr = 左翻（西式，书脊在左）；rtl = 右翻（中日文式，书脊在右） */
export type ReadingDirection = 'ltr' | 'rtl'

/** 空白页放置方式：tail = 全部堆在尾部；beforeBack = 封底保留在最后，空白插在封底之前 */
export type BlankMode = 'tail' | 'beforeBack'

/** 纸张翻面方式（双面打印如何翻到背面） */
export type FlipStyle = 'longEdge' | 'shortEdge'

/** 纸面上的格子：左格 / 右格（中间为中缝折线） */
export type Slot = 'left' | 'right'

/** 纸张的一面 */
export type SideName = 'front' | 'back'

/** 逻辑页在阅读序列中的位置描述 */
export type SlotRole =
  | 'cover' // 封面（第 1 逻辑页）
  | 'insideFront' // 封二
  | 'inner' // 普通内页
  | 'insideBack' // 封三
  | 'backCover' // 封底（最后一个真实逻辑页）
  | 'blank' // 补白页

/** 补齐到 4 的倍数后的一个槽位（真实页 or 空白页） */
export interface PaddedSlot {
  /** 补齐序列中的位置，从 1 开始 */
  paddedIndex: number
  /** 真实逻辑页编号；空白页为 null */
  logicalPage: number | null
  /** 真实页的全局序号（1..N），空白页为 null */
  realIndex: number | null
  blank: boolean
  role: SlotRole
  /** 空白归属说明，真实页为 null */
  blankNote: string | null
}

/** 纸面上一个格子的版面信息 */
export interface ImposedCell {
  slot: Slot
  slotIndex: number // 1..M，补齐序列内的位置
  slotInfo: PaddedSlot
  /** 该格朝向：箭头指向纸面上方（印刷正立）或下方（需倒置） */
  up: boolean
  /** 朝向箭头字符，直接渲染 */
  orientationArrow: '↑' | '↓'
  /** 靠中缝的方向（格子内侧即中缝）：左格朝右、右格朝左 */
  spineArrow: '→' | '←'
  spineSide: Slot
}

/** 纸张的一面（正面或背面） */
export interface SheetSide {
  side: SideName
  left: ImposedCell
  right: ImposedCell
  /** 这一面整体的顶部朝向提示 */
  topArrow: '↑' | '↓'
  /** 翻面提示文案 */
  flipHint: string
}

/** 一张纸（对折后成为一个书帖的一层，含 4 个页面） */
export interface Sheet {
  /** 册内张号，1 = 最外层（封面所在张），数字越大越靠里 */
  sheetNo: number
  /** 全册总张数 */
  totalSheets: number
  front: SheetSide
  back: SheetSide
  /** 这张纸上的全部逻辑页号（含空白用 null），便于联动定位 */
  logicalPages: (number | null)[]
}

/** 一册书（拆册后每一册独立补白） */
export interface Booklet {
  /** 册号，从 1 开始 */
  bookNo: number
  /** 本册包含的真实逻辑页号（升序） */
  realPages: number[]
  /** 本册真实页数 */
  realPageCount: number
  /** 补白数 */
  blankCount: number
  /** 补齐后页数（4 的倍数） */
  paddedCount: number
  sheetCount: number
  /** 套帖顺序：sheets[0] 为最外层 */
  sheets: Sheet[]
  /** 补齐序列（阅读顺序） */
  padded: PaddedSlot[]
}

export interface ImpositionOptions {
  /** 真实逻辑页总数（编号 1..pageCount） */
  pageCount: number
  direction: ReadingDirection
  blankMode: BlankMode
  flip: FlipStyle
}

export const SLOT_ROLE_LABEL: Record<SlotRole, string> = {
  cover: '封面',
  insideFront: '封二',
  inner: '内页',
  insideBack: '封三',
  backCover: '封底',
  blank: '补白',
}

export const SIDE_LABEL: Record<SideName, string> = {
  front: '正面',
  back: '背面',
}

export const SLOT_LABEL: Record<Slot, string> = {
  left: '左格',
  right: '右格',
}

/** 向上取整到 4 的倍数 */
export function roundUpTo4(n: number): number {
  return Math.ceil(n / 4) * 4
}

/**
 * 把一册的真实页补齐为 4 的倍数。
 * tail：空白全部追加在尾部（封底之后）；
 * beforeBack：封底（最后一个真实页）固定在补齐序列末尾，空白插在它前面。
 */
export function padPages(
  realPages: number[],
  blankMode: BlankMode,
  bookNo: number,
  bookCount: number,
): PaddedSlot[] {
  const n = realPages.length
  const m = roundUpTo4(n)
  const blanks = m - n
  const result: PaddedSlot[] = []

  const bookTag = bookCount > 1 ? `第${bookNo}册·` : ''
  const note = (where: string) => `${bookTag}${where}补白`

  const roleOf = (globalRealIdx: number): SlotRole => {
    if (globalRealIdx === 1) return 'cover'
    if (globalRealIdx === 2) return 'insideFront'
    if (globalRealIdx === n) return 'backCover'
    if (globalRealIdx === n - 1) return 'insideBack'
    return 'inner'
  }

  const pushReal = (paddedIndex: number, realOrdinal: number) => {
    result.push({
      paddedIndex,
      logicalPage: realPages[realOrdinal - 1],
      realIndex: realOrdinal,
      blank: false,
      role: roleOf(realOrdinal),
      blankNote: null,
    })
  }
  const pushBlank = (paddedIndex: number, where: string) => {
    result.push({
      paddedIndex,
      logicalPage: null,
      realIndex: null,
      blank: true,
      role: 'blank',
      blankNote: note(where),
    })
  }

  if (blanks === 0 || blankMode === 'tail') {
    for (let i = 1; i <= n; i++) pushReal(i, i)
    for (let b = 0; b < blanks; b++) pushBlank(n + b + 1, '尾部')
  } else {
    // beforeBack：前 n-1 个真实页，再补白，最后放封底
    for (let i = 1; i <= n - 1; i++) pushReal(i, i)
    for (let b = 0; b < blanks; b++) pushBlank(n + b, '封底前')
    pushReal(m, n)
  }
  return result
}

function makeCell(
  slot: Slot,
  slotIndex: number,
  info: PaddedSlot,
  flip: FlipStyle,
  side: SideName,
): ImposedCell {
  // 长边翻转：正面全部正立，背面整面倒置（上下颠倒）；短边翻转：两面都正立
  const up = side === 'front' || flip === 'shortEdge'
  return {
    slot,
    slotIndex,
    slotInfo: info,
    up,
    orientationArrow: up ? '↑' : '↓',
    spineArrow: slot === 'left' ? '→' : '←',
    spineSide: slot === 'left' ? 'right' : 'left',
  }
}

/**
 * 单册骑马钉拼版。
 * 套帖：sheetNo=1 为最外层。
 * LTR 正面 [M,1] / 背面 [2,M-1]；RTL 镜像：正面 [1,M] / 背面 [M-1,2]。
 */
export function imposeBooklet(
  realPages: number[],
  opts: Omit<ImpositionOptions, 'pageCount'>,
  bookNo: number,
  bookCount: number,
): Booklet {
  const padded = padPages(
    realPages,
    opts.blankMode,
    bookNo,
    bookCount,
  )
  const M = padded.length
  const totalSheets = M / 4
  const at = (slotIndex: number) => padded[slotIndex - 1]
  const sheets: Sheet[] = []

  for (let s = 1; s <= totalSheets; s++) {
    let frontL: number
    let frontR: number
    let backL: number
    let backR: number
    if (opts.direction === 'ltr') {
      frontL = M - 2 * (s - 1)
      frontR = 2 * s - 1
      backL = 2 * s
      backR = M - 2 * s + 1
    } else {
      frontL = 2 * s - 1
      frontR = M - 2 * (s - 1)
      backL = M - 2 * s + 1
      backR = 2 * s
    }

    const flip = opts.flip
    const front: SheetSide = {
      side: 'front',
      left: makeCell('left', frontL, at(frontL), flip, 'front'),
      right: makeCell('right', frontR, at(frontR), flip, 'front'),
      topArrow: '↑',
      flipHint:
        flip === 'longEdge'
          ? '沿长边（竖向中缝）左右翻面，背面整体上下倒置'
          : '沿短边（水平轴）上下翻面，背面保持正立',
    }
    const back: SheetSide = {
      side: 'back',
      left: makeCell('left', backL, at(backL), flip, 'back'),
      right: makeCell('right', backR, at(backR), flip, 'back'),
      topArrow: flip === 'longEdge' ? '↓' : '↑',
      flipHint:
        flip === 'longEdge'
          ? '长边翻转后的背面：整面倒置，顶部箭头朝下'
          : '短边翻转后的背面：方向不变，顶部箭头朝上',
    }

    sheets.push({
      sheetNo: s,
      totalSheets,
      front,
      back,
      logicalPages: [
        at(frontL).logicalPage,
        at(frontR).logicalPage,
        at(backL).logicalPage,
        at(backR).logicalPage,
      ],
    })
  }

  return {
    bookNo,
    realPages,
    realPageCount: realPages.length,
    blankCount: M - realPages.length,
    paddedCount: M,
    sheetCount: totalSheets,
    sheets,
    padded,
  }
}

/** 自动拆分点：每册张数不超过 maxSheets，按真实页每册最多 maxSheets*4 页切分 */
export function autoSplitPoints(pageCount: number, maxSheets: number): number[] {
  const cap = Math.max(1, maxSheets) * 4
  const cuts: number[] = []
  let atPage = cap
  while (atPage < pageCount) {
    cuts.push(atPage)
    atPage += cap
  }
  return cuts
}

/** 把拆分点（“切点之前的最后一个真实页号”数组）应用到真实页序列 */
export function groupPages(pageCount: number, splitAfter: number[]): number[][] {
  const sorted = [...new Set(splitAfter)].filter((c) => c >= 1 && c < pageCount).sort((a, b) => a - b)
  const groups: number[][] = []
  let start = 1
  for (const cut of sorted) {
    groups.push(range(start, cut))
    start = cut + 1
  }
  groups.push(range(start, pageCount))
  return groups.filter((g) => g.length > 0)
}

function range(a: number, b: number): number[] {
  const out: number[] = []
  for (let i = a; i <= b; i++) out.push(i)
  return out
}

export interface ImpositionResult {
  options: ImpositionOptions
  booklets: Booklet[]
  totalRealPages: number
  totalBlankPages: number
  totalSheets: number
}

/** 顶层：按拆分点分册，每册独立补白与拼版 */
export function impose(
  options: ImpositionOptions,
  splitAfter: number[] = [],
): ImpositionResult {
  const groups = groupPages(options.pageCount, splitAfter)
  const booklets = groups.map((g, i) =>
    imposeBooklet(g, options, i + 1, groups.length),
  )
  return {
    options,
    booklets,
    totalRealPages: options.pageCount,
    totalBlankPages: booklets.reduce((sum, b) => sum + b.blankCount, 0),
    totalSheets: booklets.reduce((sum, b) => sum + b.sheetCount, 0),
  }
}

/** 读者翻页预览的一个跨页（两个补齐槽位；封面/封底侧可能为“无页面”） */
export interface ReaderSpread {
  index: number
  /** 阅读时先看到的一侧（ltr=左, rtl=右） */
  near: PaddedSlot | null
  far: PaddedSlot | null
  /** 跨页标签，例如 “封面 · 封二” */
  label: string
}

/** 由补齐序列生成读者视角跨页序列（含封面外侧的空跨页） */
export function readerSpreads(booklet: Booklet, direction: ReadingDirection): ReaderSpread[] {
  const p = booklet.padded
  const name = (s: PaddedSlot | null) =>
    s === null ? '（纸面外）' : s.blank ? `空白${s.paddedIndex}` : `第${s.logicalPage}页`

  // 第 0 跨页是合上的书：near 侧为空，far 侧放封面（LTR 在右、RTL 在左，均为 far）
  const spreads: ReaderSpread[] = [
    {
      index: 0,
      near: null,
      far: p[0],
      label: `封面外侧 · ${name(p[0])}`,
    },
  ]

  for (let i = 1; i < p.length; i += 2) {
    const a = p[i]
    const b = p[i + 1] ?? null
    const [near, far] = direction === 'ltr' ? [a, b] : [b, a]
    spreads.push({
      index: (i + 1) / 2,
      near,
      far,
      label: `${name(near)} · ${name(far)}`,
    })
  }
  return spreads
}

export interface PageLocation {
  booklet: Booklet
  sheet: Sheet
  side: SheetSide
  cell: ImposedCell
  bookNo: number
  sheetNo: number
  sideName: SideName
}

/** 给定真实逻辑页号，找到它落在哪一册、哪张纸、哪一面、哪一格 */
export function locatePage(result: ImpositionResult, logicalPage: number): PageLocation | null {
  return locateCell(result, (info) => info.logicalPage === logicalPage)
}

/** 给定补齐槽位号（含空白页），反查位置 */
export function locateSlot(result: ImpositionResult, paddedIndex: number): PageLocation | null {
  return locateCell(result, (info) => info.paddedIndex === paddedIndex)
}

function locateCell(
  result: ImpositionResult,
  match: (info: PaddedSlot) => boolean,
): PageLocation | null {
  for (const booklet of result.booklets) {
    for (const sheet of booklet.sheets) {
      for (const sideName of ['front', 'back'] as const) {
        const side = sheet[sideName]
        for (const cell of [side.left, side.right]) {
          if (match(cell.slotInfo)) {
            return { booklet, sheet, side, cell, bookNo: booklet.bookNo, sheetNo: sheet.sheetNo, sideName }
          }
        }
      }
    }
  }
  return null
}

/** 用于比较两次拼版中“同一张纸”的签名（册号+册内张号），拆分预览高亮用 */
export function sheetSignature(loc: PageLocation): string {
  return `${loc.bookNo}-${loc.sheetNo}`
}

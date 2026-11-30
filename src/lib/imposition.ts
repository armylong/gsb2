// 骑马钉(中缝订)拼版核心逻辑 —— 纯函数,不依赖 Vue

export type ReadDirection = 'ltr' | 'rtl'
/** 看背面时纸张的翻转轴 */
export type FlipAxis = 'vertical' | 'horizontal'
/** 补白位置:尾部 / 封底前 */
export type BlankPlacement = 'tail' | 'beforeBackCover'
export type SideName = 'front' | 'back'

/** 逻辑页引用。blank=true 表示补的空白页,label 保留真实页编号供展示 */
export interface PageRef {
  /** 逻辑序号,从 1 开始;空白页为 null */
  page: number | null
  blank: boolean
  /** 该页在本册加白序列中的位置(1..序列长度) */
  slot: number
  /** 属于哪一册(0 起) */
  volume: number
  label: string
}

export interface Panel {
  ref: PageRef
  /** 面板在该面中的横向位置索引:0=左,1=右 */
  position: 'left' | 'right'
  /** 该面板靠中缝的那一边(折叠后形成书脊的一侧) */
  gutterEdge: 'left' | 'right'
  /** 朝向箭头角度(deg),0 为箭头朝上 */
  orientationDeg: number
}

export interface SheetSide {
  side: SideName
  left: Panel
  right: Panel
}

export interface Sheet {
  /** 册内张号,0 起(0 = 最外一张) */
  indexInVolume: number
  front: SheetSide
  back: SheetSide
}

export interface Volume {
  index: number
  /** 本册包含的真实页(全局页号,连续) */
  realPages: number[]
  /** 加白后的完整序列(长度为 4 的倍数) */
  sequence: PageRef[]
  sheets: Sheet[]
  blanks: PageRef[]
  /** 本册补白的放置方式(最后一册遵循用户设置,中间册只能补尾) */
  blankPlacement: BlankPlacement
  exceedsLimit: boolean
}

export interface ImpositionConfig {
  /** 真实页数 */
  pageCount: number
  direction: ReadDirection
  flipAxis: FlipAxis
  blankPlacement: BlankPlacement
  /** 单册最多张数 */
  maxSheetsPerVolume: number
  /** 分册边界:每个元素是一册的真实页数量,总和 = pageCount */
  volumeSizes: number[]
}

export interface PageLocation {
  volume: number
  sheetIndex: number
  side: SideName
  position: 'left' | 'right'
  gutterEdge: 'left' | 'right'
  orientationDeg: number
}

export const ceilToMultiple4 = (n: number) => Math.ceil(n / 4) * 4

// ---------- 加白序列 ----------

/**
 * 生成一册的加白序列。
 * realPages: 本册真实页号(全局编号)
 * placement: tail=空白接尾部;beforeBackCover=空白插在封底(本册最后一个真实页)前
 */
export function buildSequence(
  realPages: number[],
  placement: BlankPlacement,
  volumeIndex: number,
): PageRef[] {
  const padded = ceilToMultiple4(realPages.length)
  const blankCount = padded - realPages.length
  const makeBlank = (slot: number, blankOrdinal: number): PageRef => ({
    page: null,
    blank: true,
    slot,
    volume: volumeIndex,
    label: `空白 B${volumeIndex + 1}-${blankOrdinal + 1}`,
  })
  const makeReal = (page: number, slot: number): PageRef => ({
    page,
    blank: false,
    slot,
    volume: volumeIndex,
    label: String(page),
  })

  if (blankCount === 0) {
    return realPages.map((p, i) => makeReal(p, i + 1))
  }
  if (placement === 'tail' || realPages.length === 0) {
    const refs = realPages.map((p, i) => makeReal(p, i + 1))
    for (let b = 0; b < blankCount; b++) {
      refs.push(makeBlank(realPages.length + b + 1, b))
    }
    return refs
  }
  // beforeBackCover:封底(最后一个真实页)之前插入全部空白
  const refs: PageRef[] = []
  realPages.forEach((p, i) => {
    if (i === realPages.length - 1) {
      for (let b = 0; b < blankCount; b++) {
        refs.push(makeBlank(refs.length + 1, b))
      }
    }
    refs.push(makeReal(p, refs.length + 1))
  })
  return refs
}

// ---------- 单张拼版 ----------

function makePanel(
  seq: PageRef[],
  slotIndex: number,
  position: 'left' | 'right',
  gutterEdge: 'left' | 'right',
  orientationDeg: number,
): Panel {
  return { ref: seq[slotIndex], position, gutterEdge, orientationDeg }
}

/**
 * 对一册的加白序列做骑马钉拼版。
 * 序列长度必须是 4 的倍数。
 *
 * 左翻(ltr,阅读时从右往左翻页、书脊在左)—— 第 i 张:
 *   正面:左 = 2k-1-2i,右 = 2i
 *   反面:左 = 2i+1,   右 = 2k-2-2i   (均为 0 基槽位)
 * 右翻(rtl)整版左右镜像。
 */
export function imposeSequence(
  seq: PageRef[],
  direction: ReadDirection,
  flipAxis: FlipAxis,
  indexInVolume: number,
): Sheet {
  const n = seq.length
  const k = n / 2 // 折手叶数(= 张数 × 2)
  const i = indexInVolume
  const frontSlots = [2 * k - 1 - 2 * i, 2 * i]
  const backSlots = [2 * i + 1, 2 * k - 2 - 2 * i]

  // 翻转后看背面时的朝向:竖翻(翻长边)头朝上;横翻(翻短边)头朝下
  const backDeg = flipAxis === 'vertical' ? 0 : 180
  const frontDeg = 0

  if (direction === 'ltr') {
    return {
      indexInVolume,
      front: {
        side: 'front',
        left: makePanel(seq, frontSlots[0], 'left', 'right', frontDeg),
        right: makePanel(seq, frontSlots[1], 'right', 'left', frontDeg),
      },
      back: {
        side: 'back',
        left: makePanel(seq, backSlots[0], 'left', 'right', backDeg),
        right: makePanel(seq, backSlots[1], 'right', 'left', backDeg),
      },
    }
  }
  // rtl:仅左右镜像页号所在半版;靠中缝的边恒为版面中央侧
  // (左半版的右边、右半版的左边),与阅读方向无关
  return {
    indexInVolume,
    front: {
      side: 'front',
      left: makePanel(seq, frontSlots[1], 'left', 'right', frontDeg),
      right: makePanel(seq, frontSlots[0], 'right', 'left', frontDeg),
    },
    back: {
      side: 'back',
      left: makePanel(seq, backSlots[1], 'left', 'right', backDeg),
      right: makePanel(seq, backSlots[0], 'right', 'left', backDeg),
    },
  }
}

// ---------- 分册 ----------

export function defaultVolumeSizes(pageCount: number, maxSheetsPerVolume: number): number[] {
  if (pageCount <= 0) return []
  const cap = Math.max(1, maxSheetsPerVolume) * 4
  const sizes: number[] = []
  let rest = pageCount
  while (rest > cap) {
    sizes.push(cap)
    rest -= cap
  }
  sizes.push(rest)
  return sizes
}

export function buildVolumes(config: ImpositionConfig): Volume[] {
  const { direction, flipAxis, blankPlacement, maxSheetsPerVolume } = config
  const rawSizes =
    config.volumeSizes.length > 0
      ? config.volumeSizes.map((s) => Math.floor(s)).filter((s) => s >= 1)
      : []
  const sizes =
    rawSizes.length > 0 && rawSizes.reduce((a, b) => a + b, 0) === config.pageCount
      ? rawSizes
      : defaultVolumeSizes(config.pageCount, config.maxSheetsPerVolume)

  const volumes: Volume[] = []
  let cursor = 1
  sizes.forEach((size, vi) => {
    const realPages = Array.from({ length: size }, (_, j) => cursor + j)
    cursor += size
    // 中间册没有"封底"概念,补白只能放尾部
    const isLast = vi === sizes.length - 1
    const placement: BlankPlacement = isLast ? blankPlacement : 'tail'
    const sequence = buildSequence(realPages, placement, vi)
    const sheetCount = sequence.length / 4
    const sheets = Array.from({ length: sheetCount }, (_, si) =>
      imposeSequence(sequence, direction, flipAxis, si),
    )
    volumes.push({
      index: vi,
      realPages,
      sequence,
      sheets,
      blanks: sequence.filter((r) => r.blank),
      blankPlacement: placement,
      exceedsLimit: sheetCount > Math.max(1, maxSheetsPerVolume),
    })
  })
  return volumes
}

// ---------- 页面定位 ----------

export function locatePage(volumes: Volume[], page: number): PageLocation | null {
  for (const vol of volumes) {
    for (const sheet of vol.sheets) {
      for (const side of [sheet.front, sheet.back] as SheetSide[]) {
        for (const panel of [side.left, side.right]) {
          if (panel.ref.page === page) {
            return {
              volume: vol.index,
              sheetIndex: sheet.indexInVolume,
              side: side.side,
              position: panel.position,
              gutterEdge: panel.gutterEdge,
              orientationDeg: panel.orientationDeg,
            }
          }
        }
      }
    }
  }
  return null
}

// ---------- 读者翻页预览 ----------

export interface ReaderSpread {
  /** 展口序号,0 起 */
  index: number
  /** 左面板(rtl 下只是屏幕位置,阅读顺序相反) */
  left: PageRef | null
  right: PageRef | null
  /** 封面单页 / 封底单页时另半边为 null */
  kind: 'cover' | 'spread' | 'back-cover'
}

/**
 * 读者视角的跨页序列(顺着屏幕 1..N 的翻页顺序)。
 * 用加白序列构造:每张纸贡献两个跨页位置。
 */
export function buildReaderSpreads(volume: Volume, direction: ReadDirection): ReaderSpread[] {
  const seq = volume.sequence
  const n = seq.length
  const half = n / 2
  const at = (slot0: number) => seq[slot0]
  const spreads: ReaderSpread[] = []

  if (direction === 'ltr') {
    // 封面(右半),然后 [2,3],[4,5]...,封底(左半)
    spreads.push({ index: 0, left: null, right: at(0), kind: 'cover' })
    for (let s = 0; s < half - 1; s++) {
      spreads.push({
        index: s + 1,
        left: at(2 * s + 1),
        right: at(2 * s + 2),
        kind: 'spread',
      })
    }
    spreads.push({ index: half, left: at(n - 1), right: null, kind: 'back-cover' })
  } else {
    // 右翻:封面在左半,跨页左右对调,封底在右半
    spreads.push({ index: 0, left: at(0), right: null, kind: 'cover' })
    for (let s = 0; s < half - 1; s++) {
      spreads.push({
        index: s + 1,
        left: at(2 * s + 2),
        right: at(2 * s + 1),
        kind: 'spread',
      })
    }
    spreads.push({ index: half, left: null, right: at(n - 1), kind: 'back-cover' })
  }
  return spreads
}

/**
 * 版式与落位：把模坐标换算成打印像素，并生成打印机栅格。
 *
 * 两个坐标系：
 *  - 原始边界：模坐标 × 模宽，连续浮点（打印头的理论几何）。
 *  - 整像素边界：对原始边界四舍五入到打印机像素，条宽因此变宽、变窄或消失。
 */

import { encode, MIN_MARGIN_MM, MAX_MARGIN_MM, type CodeElement, type EncodedCode } from './rule'

export interface LabelSpec {
  widthMm: number
  dpi: number
  marginMm: number
}

/** 标签高固定 12mm，条码本身占 8mm，上下各留 2mm 白边。 */
export const LABEL_HEIGHT_MM = 12
export const BAR_TOP_MM = 2
export const BAR_HEIGHT_MM = 8

export const MIN_WIDTH_MM = 20
export const MAX_WIDTH_MM = 60
export const DPI_OPTIONS = [150, 203, 300, 600] as const

export interface SnappedElement {
  element: CodeElement
  /** 原始连续边界，单位：打印机像素 */
  idealStartPx: number
  idealEndPx: number
  /** 整像素边界 */
  startPx: number
  endPx: number
  /** 整像素后的宽度 */
  widthPx: number
  /** 原始宽度 */
  idealWidthPx: number
}

export interface Layout {
  code: string
  spec: LabelSpec
  encoded: EncodedCode
  pxPerMm: number
  labelWidthPx: number
  labelHeightPx: number
  /** 单侧留白，已落到整像素 */
  marginPx: number
  symbolStartPx: number
  symbolEndPx: number
  modulePx: number
  elements: SnappedElement[]
  /** 打印栅格：1 = 白、0 = 黑。总长 labelWidthPx × labelHeightPx */
  raster: Uint8Array
  /** 条码在纵向的起止像素（整像素） */
  barTopPx: number
  barBottomPx: number
}

export function labelWidthInPx(spec: LabelSpec): number {
  return Math.round((spec.widthMm * spec.dpi) / 25.4)
}

export function labelHeightInPx(spec: LabelSpec): number {
  return Math.round((LABEL_HEIGHT_MM * spec.dpi) / 25.4)
}

export function clampSpec(spec: LabelSpec): LabelSpec {
  return {
    widthMm: Math.min(MAX_WIDTH_MM, Math.max(MIN_WIDTH_MM, spec.widthMm)),
    dpi: Math.min(1200, Math.max(96, Math.round(spec.dpi))),
    marginMm: Math.min(MAX_MARGIN_MM, Math.max(MIN_MARGIN_MM, spec.marginMm)),
  }
}

export function buildLayout(code: string, rawSpec: LabelSpec): Layout {
  const spec = clampSpec(rawSpec)
  const encoded = encode(code)
  const pxPerMm = spec.dpi / 25.4
  const labelWidthPx = Math.round(spec.widthMm * pxPerMm)
  const labelHeightPx = Math.round(LABEL_HEIGHT_MM * pxPerMm)

  let marginPx = Math.round(spec.marginMm * pxPerMm)
  if (labelWidthPx - 2 * marginPx < 1) {
    marginPx = Math.floor((labelWidthPx - 1) / 2)
  }
  const symbolStartPx = marginPx
  const symbolEndPx = labelWidthPx - marginPx
  const usablePx = symbolEndPx - symbolStartPx
  const modulePx = usablePx / encoded.totalModules

  const elements: SnappedElement[] = encoded.elements.map((element) => {
    const idealStartPx = symbolStartPx + element.startModule * modulePx
    const idealEndPx = symbolStartPx + element.endModule * modulePx
    const startPx = Math.round(idealStartPx)
    const endPx = Math.round(idealEndPx)
    return {
      element,
      idealStartPx,
      idealEndPx,
      startPx,
      endPx,
      widthPx: endPx - startPx,
      idealWidthPx: idealEndPx - idealStartPx,
    }
  })

  const barTopPx = Math.round(BAR_TOP_MM * pxPerMm)
  const barBottomPx = Math.round((BAR_TOP_MM + BAR_HEIGHT_MM) * pxPerMm)
  const raster = new Uint8Array(labelWidthPx * labelHeightPx).fill(1)

  for (const item of elements) {
    if (item.element.kind !== 'bar') continue
    const x0 = Math.max(0, Math.min(labelWidthPx, item.startPx))
    const x1 = Math.max(0, Math.min(labelWidthPx, item.endPx))
    for (let y = barTopPx; y < barBottomPx && y < labelHeightPx; y++) {
      const row = y * labelWidthPx
      for (let x = x0; x < x1; x++) raster[row + x] = 0
    }
  }

  return {
    code,
    spec,
    encoded,
    pxPerMm,
    labelWidthPx,
    labelHeightPx,
    marginPx,
    symbolStartPx,
    symbolEndPx,
    modulePx,
    elements,
    raster,
    barTopPx,
    barBottomPx,
  }
}

/** 该版式下，一窄条／一宽条的理论宽度（毫米），用于说明 */
export function widthsInMm(layout: Layout): { narrowMm: number; wideMm: number } {
  return {
    narrowMm: layout.modulePx / layout.pxPerMm,
    wideMm: (layout.modulePx * 2) / layout.pxPerMm,
  }
}

/** 取一行打印栅格，按黑/白段落返回，供读回与绘图使用。 */
export interface PixelRun {
  value: 0 | 1
  startPx: number
  endPx: number
  widthPx: number
}

export function rasterRuns(raster: Uint8Array, widthPx: number, row = 0, heightPx = 1): PixelRun[] {
  const runs: PixelRun[] = []
  let current: 0 | 1 | null = null
  let start = 0
  for (let x = 0; x < widthPx; x++) {
    let black = true
    for (let y = row; y < row + heightPx; y++) {
      if (raster[y * widthPx + x] === 1) {
        black = false
        break
      }
    }
    const value: 0 | 1 = black ? 0 : 1
    if (current === null) {
      current = value
      start = x
    } else if (value !== current) {
      runs.push({ value: current, startPx: start, endPx: x, widthPx: x - start })
      current = value
      start = x
    }
  }
  if (current !== null) runs.push({ value: current, startPx: start, endPx: widthPx, widthPx: widthPx - start })
  return runs
}

/** 一行里实际存在的黑色段（用于读回，不受上下白边影响）。 */
export function blackRunsOf(layout: Layout): PixelRun[] {
  return rasterRuns(layout.raster, layout.labelWidthPx, layout.barTopPx, layout.barBottomPx - layout.barTopPx).filter(
    (run) => run.value === 0,
  )
}

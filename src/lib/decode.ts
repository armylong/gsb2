/**
 * 模拟沿标签横向读回。
 *
 * 读回只看打印栅格上的一行像素，不看生成时的模数信息：
 * 先找黑段、再用数字区黑段的宽窄中值把每根条分成窄/宽，最后按 5 条一位对照图案表。
 * 另外把整像素边界与理论边界的差异整理成「哪一段宽度变了 / 哪一段消失了」，
 * 每条都带像素位置，读失败时也能回到图上定位。
 */

import { DIGIT_PATTERN, describeElement, type CodeElement } from './rule'
import { buildLayout, type LabelSpec, type Layout, type PixelRun } from './layout'

export type FindingKind = 'bar-vanished' | 'gap-vanished' | 'bar-width-shift' | 'gap-width-shift'

export interface SegmentFinding {
  kind: FindingKind
  /** 对应元素在 encode() 里的下标 */
  elementIndex: number
  /** 图上定位用的像素位置（取该元素理论起点） */
  positionPx: number
  /** 人类可读的位置，如「第 3 位第 2 个条间空」 */
  label: string
  /** 理论宽度（像素，连续值） */
  idealWidthPx: number
  /** 整像素后的宽度 */
  actualWidthPx: number
  detail: string
}

export type DecodeFailureKind = 'empty' | 'guard' | 'run-count' | 'flat' | 'pattern' | 'content'

export interface DecodeFailure {
  kind: DecodeFailureKind
  message: string
  /** 图上定位（像素） */
  positionPx: number | null
  /** 出错的第几位（0 基），若可定位 */
  digitIndex: number | null
}

export interface DigitRead {
  digitIndex: number
  expectedDigit: number
  px: number[]
  classified: number[]
  decodedDigit: number | null
  startPx: number
}

export interface DecodeResult {
  ok: boolean
  decodedDigits: number[]
  decodedText: string
  expectedText: string
  failure: DecodeFailure | null
  /** 宽度变化 / 消失的段落，按位置排列 */
  findings: SegmentFinding[]
  blackRunCount: number
  expectedBlackRunCount: number
  /** 图上一行像素的黑白段落 */
  runs: PixelRun[]
  classify: { minPx: number; maxPx: number; thresholdPx: number } | null
  perDigit: DigitRead[]
}

const WIDTH_SHIFT_PX = 0.5

/** 结构上的黑条数量（哨 + 数字条）。 */
function expectedBarsOf(elements: CodeElement[]): number {
  return elements.filter((el) => el.kind === 'bar').length
}

/**
 * 收集整像素造成的宽度偏差。
 * 只有偏差达到半个像素、或直接消失的段落才计入，避免把正常取整的零头全列出来。
 */
export function collectFindings(layout: Layout): SegmentFinding[] {
  const findings: SegmentFinding[] = []
  for (const item of layout.elements) {
    const el = item.element
    const actual = item.widthPx
    const ideal = item.idealWidthPx
    const label = describeElement(el)
    const positionPx = Math.round(item.idealStartPx)

    if (actual <= 0) {
      findings.push({
        kind: el.kind === 'bar' ? 'bar-vanished' : 'gap-vanished',
        elementIndex: el.index,
        positionPx,
        label,
        idealWidthPx: ideal,
        actualWidthPx: actual,
        detail:
          el.kind === 'bar'
            ? `${label}落整像素后宽度为 0，整根条没有印出来`
            : `${label}落整像素后宽度为 0，两侧黑条并成了一段`,
      })
      continue
    }
    if (Math.abs(actual - ideal) >= WIDTH_SHIFT_PX) {
      const direction = actual > ideal ? '变宽' : '变窄'
      findings.push({
        kind: el.kind === 'bar' ? 'bar-width-shift' : 'gap-width-shift',
        elementIndex: el.index,
        positionPx,
        label,
        idealWidthPx: ideal,
        actualWidthPx: actual,
        detail: `${label}${direction} ${Math.abs(actual - ideal).toFixed(2)}px（理论 ${ideal.toFixed(2)}px，落位 ${actual}px）`,
      })
    }
  }
  return findings
}

/** 取条码纵向中间一行，返回黑白段落。 */
function runsAtMiddleRow(layout: Layout): PixelRun[] {
  const row = Math.floor((layout.barTopPx + layout.barBottomPx) / 2)
  return runsAtRow(layout.raster, layout.labelWidthPx, row)
}

export function runsAtRow(raster: Uint8Array, widthPx: number, row: number): PixelRun[] {
  const runs: PixelRun[] = []
  let current: 0 | 1 | null = null
  let start = 0
  for (let x = 0; x < widthPx; x++) {
    const value: 0 | 1 = raster[row * widthPx + x] === 0 ? 0 : 1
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

/** 对单个版式做一次完整读回。 */
export function decodeLayout(layout: Layout): DecodeResult {
  const findings = collectFindings(layout)
  const runs = runsAtMiddleRow(layout)
  const blackRuns = runs.filter((run) => run.value === 0)
  const expectedDigits = [...layout.code].map(Number)
  const n = expectedDigits.length
  const expectedBlackRunCount = expectedBarsOf(layout.encoded.elements)

  const base = {
    expectedText: layout.code,
    findings,
    blackRunCount: blackRuns.length,
    expectedBlackRunCount,
    runs,
  }

  if (blackRuns.length === 0) {
    return {
      ...base,
      ok: false,
      decodedDigits: [],
      decodedText: '',
      classify: null,
      perDigit: [],
      failure: {
        kind: 'empty',
        message: '条码区域一行全白，没读到任何黑条',
        positionPx: layout.symbolStartPx,
        digitIndex: null,
      },
    }
  }

  const widths = blackRuns.map((run) => run.widthPx)
  const digitWidths = widths.slice(2, 2 + 5 * n)
  const minPx = digitWidths.length ? Math.min(...digitWidths) : 0
  const maxPx = digitWidths.length ? Math.max(...digitWidths) : 0
  const threshold = (minPx + maxPx) / 2
  const classify = digitWidths.length ? { minPx, maxPx, thresholdPx: threshold } : null

  // 结构先过：段数不对说明有并条，后面的逐位对齐没有意义。
  if (blackRuns.length !== expectedBlackRunCount) {
    const missing = expectedBlackRunCount - blackRuns.length
    const firstFind = findings[0]
    return {
      ...base,
      ok: false,
      decodedDigits: [],
      decodedText: '',
      classify,
      perDigit: [],
      failure: {
        kind: 'run-count',
        message:
          missing > 0
            ? `读到 ${blackRuns.length} 段黑条，符号应有 ${expectedBlackRunCount} 段，少了 ${missing} 段（相邻黑条并到一起）`
            : `读到 ${blackRuns.length} 段黑条，符号应有 ${expectedBlackRunCount} 段，多了 ${-missing} 段`,
        positionPx: firstFind ? firstFind.positionPx : layout.symbolStartPx,
        digitIndex: firstFind ? (layout.encoded.elements[firstFind.elementIndex]?.digitIndex ?? null) : null,
      },
    }
  }

  // 端哨：两根粗条都要达到宽条基准，否则扫描器找不到起止。
  const guardBars = [
    { run: blackRuns[0], index: 0 },
    { run: blackRuns[1], index: 1 },
    { run: blackRuns[blackRuns.length - 2], index: 2 },
    { run: blackRuns[blackRuns.length - 1], index: 3 },
  ]
  for (const { run, index } of guardBars) {
    if (run.widthPx < Math.max(threshold, minPx + 0.5)) {
      return {
        ...base,
        ok: false,
        decodedDigits: [],
        decodedText: '',
        classify,
        perDigit: [],
        failure: {
          kind: 'guard',
          message: `${index < 2 ? '起始' : '终止'}哨第 ${(index % 2) + 1} 根粗条只有 ${run.widthPx}px，不到宽条基准，扫描器认不出端哨`,
          positionPx: run.startPx,
          digitIndex: null,
        },
      }
    }
  }

  if (!classify || classify.maxPx - classify.minPx < 1) {
    return {
      ...base,
      ok: false,
      decodedDigits: [],
      decodedText: '',
      classify,
      perDigit: [],
      failure: {
        kind: 'flat',
        message: `数字区黑条最窄 ${minPx}px、最宽 ${maxPx}px，没有宽窄差别，分不出宽条`,
        positionPx: blackRuns[2]?.startPx ?? layout.symbolStartPx,
        digitIndex: 0,
      },
    }
  }

  const thresholdSafe = Math.max(threshold, minPx + 0.5)
  const perDigit: DigitRead[] = []
  const decodedDigits: number[] = []
  let failure: DecodeFailure | null = null

  for (let d = 0; d < n; d++) {
    const start = 2 + d * 5
    const group = widths.slice(start, start + 5)
    const startPx = blackRuns[start]?.startPx ?? layout.symbolStartPx
    const classified = group.map((w) => (w >= thresholdSafe ? 2 : 1))
    const matches: number[] = []
    for (let digit = 0; digit <= 9; digit++) {
      if (DIGIT_PATTERN[digit].every((v, i) => v === classified[i])) matches.push(digit)
    }
    perDigit.push({
      digitIndex: d,
      expectedDigit: expectedDigits[d],
      px: group,
      classified,
      decodedDigit: matches.length === 1 ? matches[0] : null,
      startPx,
    })
    if (matches.length === 1) {
      decodedDigits.push(matches[0])
      if (matches[0] !== expectedDigits[d] && !failure) {
        failure = {
          kind: 'content',
          message: `第 ${d + 1} 位读成 ${matches[0]}，原编号是 ${expectedDigits[d]}`,
          positionPx: startPx,
          digitIndex: d,
        }
      }
    } else {
      if (!failure) {
        failure = {
          kind: 'pattern',
          message:
            matches.length === 0
              ? `第 ${d + 1} 位读到的条宽 ${group.join('/')}px，按窄/宽判成 ${classified.join('/')}，图案表里没有对应数字`
              : `第 ${d + 1} 位条宽 ${group.join('/')}px 同时落在 ${matches.join(' 和 ')} 的图案上，读法有歧义`,
          positionPx: startPx,
          digitIndex: d,
        }
      }
    }
  }

  return {
    ...base,
    ok: failure === null,
    decodedDigits,
    decodedText: decodedDigits.join(''),
    classify,
    perDigit,
    failure,
  }
}

/** 便捷入口：编号 + 版式 → 读回结果。 */
export function decode(code: string, spec: LabelSpec): DecodeResult {
  return decodeLayout(buildLayout(code, spec))
}

/** 读回失败的位置描述，供结果旁展示。 */
export function failureLocation(result: DecodeResult): string | null {
  if (!result.failure || result.failure.positionPx === null) return null
  if (result.failure.digitIndex !== null) {
    return `第 ${result.failure.digitIndex + 1} 位附近 · x=${result.failure.positionPx}px`
  }
  return `x=${result.failure.positionPx}px（距标签左边框）`
}

/** 读回结果的简短结论，供并排比较的标题行使用。 */
export function resultSummary(result: DecodeResult): string {
  if (result.ok) return '可读'
  switch (result.failure?.kind) {
    case 'run-count':
      return '并条，段数不对'
    case 'guard':
      return '端哨不可辨'
    case 'pattern':
      return '宽窄对不上'
    case 'flat':
      return '无宽窄差别'
    case 'empty':
      return '没有黑条'
    case 'content':
      return '读出的内容不符'
    default:
      return '不可读'
  }
}

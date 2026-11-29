/**
 * 确定性的文字折行估算。
 *
 * 真实浏览器里我们会用 Range.getClientRects() 直接数行;
 * 这里保留一套与 DOM 无关的估算, 用于:
 *  - 挂载前的版位规划 (双栏是否放得下、按钮是否换行);
 *  - 单元测试和没有布局引擎的环境 (jsdom)。
 *
 * 估算按字符类别给宽度, 而不是简单按字符数, 否则中英混排的
 * 折行位置会和真实浏览器差出一整行。
 */

import type { TextMetrics } from './types'

const CJK_RANGES: Array<[number, number]> = [
  [0x2e80, 0x2fff],
  [0x3000, 0x303f],
  [0x3040, 0x30ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xffef],
]

const NARROW_CHARS = new Set([
  'i', 'l', 'j', 't', 'f', 'r', 'I', '.', ',', ':', ';', "'", '!', '|',
  '(', ')', '[', ']', '·', '、', '，', '。', '“', '”', '‘', '’',
])
const WIDE_LATIN = new Set(['m', 'w', 'M', 'W', '@', '%', '&'])

export function isCjk(codePoint: number): boolean {
  return CJK_RANGES.some(([lo, hi]) => codePoint >= lo && codePoint <= hi)
}

/** 字符宽度, 单位 em。 */
export function charWidthEm(ch: string): number {
  const code = ch.codePointAt(0)
  if (code === undefined) return 0
  if (ch === ' ' || ch === ' ' || ch === '\t') return 0.28
  if (isCjk(code)) return 1
  if (WIDE_LATIN.has(ch)) return 0.85
  if (NARROW_CHARS.has(ch)) return 0.29
  if (ch >= '0' && ch <= '9') return 0.56
  if (ch >= 'A' && ch <= 'Z') return 0.63
  if (ch >= 'a' && ch <= 'z') return 0.52
  if (ch === '-' || ch === '/') return 0.38
  return 0.5
}

export function estimateTextWidthPx(text: string, fontPx: number): number {
  let em = 0
  for (const ch of text) em += charWidthEm(ch)
  return em * fontPx
}

/** 最小可断单元。空白是粘合符, 断行时不保留在行尾。 */
interface TextUnit {
  text: string
  widthPx: number
  isSpace: boolean
  /** 允许在其之前断行。拉丁单词内部为 false。 */
  breakBefore: boolean
}

/**
 * 切成最小可断单元:
 *  - 拉丁单词整体不可断 (长 URL/长单词会真的溢出);
 *  - 每个 CJK 字符都可断;
 *  - 空白单独成单元, 断行时丢弃。
 */
export function segmentWords(text: string, fontPx: number): TextUnit[] {
  const units: TextUnit[] = []
  let word = ''

  const flushWord = () => {
    if (word.length === 0) return
    units.push({
      text: word,
      widthPx: estimateTextWidthPx(word, fontPx),
      isSpace: false,
      breakBefore: true,
    })
    word = ''
  }

  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (isCjk(code)) {
      flushWord()
      units.push({
        text: ch,
        widthPx: charWidthEm(ch) * fontPx,
        isSpace: false,
        breakBefore: true,
      })
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '　') {
      flushWord()
      units.push({
        text: ch,
        widthPx: charWidthEm(ch) * fontPx,
        isSpace: true,
        breakBefore: false,
      })
      continue
    }
    word += ch
  }
  flushWord()
  return units
}

export interface WrapOptions {
  /** 可用宽度 (px)。 */
  maxWidthPx: number
  fontPx: number
  /** 超过这个行数就截断计数, 避免极窄栏下估算过慢。 */
  maxLines?: number
}

/**
 * 贪心折行。返回行数、最长一行宽度, 以及任何一个放不下的不可断单元
 * 造成的溢出量。溢出 > 0 才是"确实超宽"; 只是折成多行不算。
 */
export function measureText(text: string, options: WrapOptions): TextMetrics {
  const maxWidth = Math.max(1, options.maxWidthPx)
  const maxLines = options.maxLines ?? 400
  const units = segmentWords(text, options.fontPx)

  let lines = 0
  let lineWidth = 0
  let widest = 0
  let unbreakable = false

  const commit = () => {
    widest = Math.max(widest, lineWidth)
    lines += 1
    lineWidth = 0
  }

  for (const unit of units) {
    if (unit.isSpace && lineWidth === 0) continue // 行首空白丢弃

    if (unit.widthPx > maxWidth && !unit.isSpace) {
      // 不可断单元本身就比一行宽: 真实浏览器会让它溢出所在行。
      unbreakable = true
      if (lineWidth > 0) commit()
      lineWidth = unit.widthPx
      commit()
      continue
    }

    if (unit.breakBefore && lineWidth > 0 && lineWidth + unit.widthPx > maxWidth) {
      commit()
    }
    lineWidth += unit.widthPx
    if (lines >= maxLines) break
  }
  if (lineWidth > 0 || lines === 0) commit()

  const overflow = unbreakable ? Math.max(0, widest - maxWidth) : 0
  return {
    lines,
    widthPx: Math.round(widest * 100) / 100,
    overflowPx: Math.round(overflow * 100) / 100,
    unbreakableOverflow: unbreakable,
  }
}

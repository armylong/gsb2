/**
 * 原稿文字分类与切分。
 * 只做一件事：把横排原稿切成带 offset / 类别 / 段号的 CharRef 列表，
 * 并给出简化的「列首 / 列尾禁则」字符集。
 */
import type { CharClass, CharRef } from './types'

/** 汉字（含 CJK 扩展 A、兼容汉字） */
const HAN_RE = /[㐀-䶿一-鿿豈-﫿]/

/** 数字：ASCII 与全角 */
const DIGIT_RE = /[0-9０-９]/

/** 列首禁忌：这些字（句读 / 右引号 / 右括号）不允许出现在一竖列的最上头一格 */
export const HEAD_FORBIDDEN = new Set([
  '。', '．', '.', '，', ',', '、', '；', ';', '：', ':',
  '？', '?', '！', '!', '…', '—', '～', '·',
  '”', '’', '」', '』', '）', '〕', '】', '》', '〉', '》',
  '”',
])

/** 列尾禁忌：这些字（左引号 / 左括号）不允许被甩在一竖列的最底下一格 */
export const TAIL_FORBIDDEN = new Set([
  '“', '‘', '「', '『', '（', '〔', '【', '《', '〈', '«',
])

/** 句读标点（可作为「标点附前字」合占的候选） */
export const PUNCT_ATTACHABLE = new Set([
  '。', '．', '.', '，', ',', '、', '；', ';', '：', ':',
  '？', '?', '！', '!', '…', '—', '～', '·',
])

/** 左引号 / 左括号（quoteAttach 时与后字合占） */
export const OPEN_QUOTE = new Set([
  '“', '‘', '「', '『', '（', '〔', '【', '《', '〈', '«',
])

/** 右引号 / 右括号（quoteAttach 时附前字） */
export const CLOSE_QUOTE = new Set([
  '”', '’', '」', '』', '）', '〕', '】', '》', '〉', '»',
])

export function classifyChar(ch: string): CharClass {
  if (HAN_RE.test(ch)) return 'han'
  if (DIGIT_RE.test(ch)) return 'digit'
  if (OPEN_QUOTE.has(ch)) return 'quote-open'
  if (CLOSE_QUOTE.has(ch)) return 'quote-close'
  if (HEAD_FORBIDDEN.has(ch)) {
    return PUNCT_ATTACHABLE.has(ch) ? 'punct-stop' : 'punct-comma'
  }
  return 'other'
}

/** 规范化全角数字为 ASCII（仅用于判断连号；展示仍用原字） */
export function isDigitChar(ch: string): boolean {
  return DIGIT_RE.test(ch)
}

export interface TokenizeResult {
  chars: CharRef[]
  /** 每段在 chars 数组中的起止下标 */
  paragraphs: { index: number; start: number; end: number; rawStart: number; rawEnd: number; text: string }[]
}

/**
 * 切分原稿。换行（\n / \r\n / \r）分段；空行不产生空段，
 * 但连续换行之间的边界仍只对应一次段落切换。
 */
export function tokenize(text: string): TokenizeResult {
  const chars: CharRef[] = []
  const paragraphs: TokenizeResult['paragraphs'] = []
  let paraIndex = -1
  let paraCharStart = 0
  let rawSegStart = 0
  let lineHasContent = false

  const closeParagraph = (rawEnd: number) => {
    if (paraIndex < 0) return
    paragraphs.push({
      index: paraIndex,
      start: paraCharStart,
      end: chars.length,
      rawStart: rawSegStart,
      rawEnd,
      text: text.slice(rawSegStart, rawEnd),
    })
  }

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++ // 吞掉 CRLF 的 LF
      if (lineHasContent) {
        closeParagraph(i)
        paraIndex = -1
        lineHasContent = false
      }
      continue
    }
    if (paraIndex < 0) {
      paraIndex = paragraphs.length
      paraCharStart = chars.length
      rawSegStart = i
    }
    lineHasContent = true
    chars.push({
      ch,
      offset: i,
      seq: chars.length,
      cls: classifyChar(ch),
      paragraph: paraIndex,
    })
  }
  if (lineHasContent) closeParagraph(text.length)

  return { chars, paragraphs }
}

/** 把一段原稿按「显示宽度直觉」切成可换行的纯文本行信息（供原稿面板统计用） */
export function describeRule(char: CharRef, kind: 'head' | 'tail'): string {
  if (kind === 'head') {
    if (/[。！？；…]/.test(char.ch)) return `句末标点「${char.ch}」不能开新列（列首禁则）`
    if (/[，、：]/.test(char.ch)) return `句读标点「${char.ch}」不能开新列（列首禁则）`
    return `右引号 / 右括号「${char.ch}」不能开新列（列首禁则）`
  }
  return `左引号 / 左括号「${char.ch}」要留给后面的字，不能落在列尾（列尾禁则）`
}

import type { Token } from './types'

/**
 * 把编号原文切成片段。
 * - 连续数字 -> 一个 num 片段(前导零保留在 raw 里, 数值放在 num 里)
 * - 空格(含全角空格)各自成 space 片段, 中间空格不丢失
 * - 其余字符(中文、字母、符号)逐字成 text 片段, 中文逐字保留
 */
export function tokenize(code: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < code.length) {
    const ch = code[i]
    if (isDigit(ch)) {
      let raw = ''
      while (i < code.length && isDigit(code[i])) {
        raw += code[i]
        i++
      }
      tokens.push({ kind: 'num', raw, num: Number(raw) })
      continue
    }
    if (isSpace(ch)) {
      tokens.push({ kind: 'space', raw: ch, num: null })
      i++
      continue
    }
    tokens.push({ kind: 'text', raw: ch, num: null })
    i++
  }
  return tokens
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9'
}

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '　' || ch === '\t'
}

/** 片段的可读展示名, 用于解释面板 */
export function describeToken(token: Token): string {
  switch (token.kind) {
    case 'num':
      return `数字「${token.raw}」(数值 ${token.num}${token.raw.length > 1 && token.raw.startsWith('0') ? ', 带前导零' : ''})`
    case 'space':
      return token.raw === '　' ? '全角空格' : '空格'
    default:
      return `文字「${token.raw}」`
  }
}

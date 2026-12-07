import type { AtomMap, FormulaError, FormulaToken, ParsedFormula } from './types'

const isUpper = (ch: string) => ch >= 'A' && ch <= 'Z'
const isLower = (ch: string) => ch >= 'a' && ch <= 'z'
const isDigit = (ch: string) => ch >= '0' && ch <= '9'

function addInto(target: AtomMap, source: AtomMap, factor: number) {
  for (const [symbol, count] of Object.entries(source)) {
    target[symbol] = (target[symbol] ?? 0) + count * factor
  }
}

class Parser {
  private pos = 0
  private readonly rootAtoms: AtomMap = {}
  private readonly tokens: FormulaToken[] = []
  private error: FormulaError | null = null

  constructor(private readonly raw: string) {}

  parse(): ParsedFormula {
    this.parseGroups(this.rootAtoms, true)
    if (!this.error && this.pos < this.raw.length) {
      this.fail(this.pos, 1, '无法识别的字符，应为元素符号或左括号')
    }
    if (this.error) {
      const rest = this.raw.slice(this.error.index)
      if (rest.length > 0) {
        this.tokens.push({ kind: 'text', text: rest, index: this.error.index })
      }
    }
    const empty = this.raw.trim().length === 0
    if (empty && !this.error) {
      this.fail(0, 0, '分子式不能为空')
    }
    return {
      raw: this.raw,
      ok: this.error === null && !empty,
      atoms: this.rootAtoms,
      tokens: this.tokens,
      error: this.error,
    }
  }

  private fail(index: number, length: number, message: string): boolean {
    if (!this.error) this.error = { index, length, message }
    return false
  }

  private peek(): string {
    return this.raw[this.pos] ?? ''
  }

  /** 连续解析若干 group 并累加进 into，直到遇到 ')' 或串尾或非法字符 */
  private parseGroups(into: AtomMap, topLevel: boolean): boolean {
    while (this.pos < this.raw.length && !this.error) {
      const ch = this.peek()
      if (ch === ')') {
        if (topLevel) return this.fail(this.pos, 1, '缺少与右括号配对的左括号')
        return true
      }
      if (ch !== '(' && !isUpper(ch)) {
        return this.fail(this.pos, 1, '应为元素符号（大写字母开头）或左括号')
      }
      const group = this.parseGroup(into)
      if (!group) return false
      addInto(into, group, 1)
    }
    return !this.error
  }

  /**
   * 解析一个分组。成功时返回该分组的原子表；
   * 括号未闭合等错误时，把已解析的半成品直接并入 partialSink，返回 null。
   */
  private parseGroup(partialSink: AtomMap): AtomMap | null {
    if (this.peek() === '(') {
      const parenIndex = this.pos
      this.tokens.push({ kind: 'paren', text: '(', index: this.pos })
      this.pos++
      const innerStart = this.pos
      const inner: AtomMap = {}
      this.parseGroups(inner, false)
      if (this.error) {
        // 式子写到一半（如 Ca(OH）：把括号内已解析部分并入，便于半成品统计
        addInto(partialSink, inner, 1)
        return null
      }
      if (this.pos >= this.raw.length || this.peek() !== ')') {
        addInto(partialSink, inner, 1)
        this.fail(parenIndex, this.raw.length - parenIndex, '左括号没有闭合的右括号')
        return null
      }
      if (this.pos === innerStart) {
        this.fail(parenIndex + 1, 0, '括号内不能为空')
        return null
      }
      this.tokens.push({ kind: 'paren', text: ')', index: this.pos })
      this.pos++
      const factor = this.trySubscript()
      if (factor === null) return null
      const scaled: AtomMap = {}
      addInto(scaled, inner, factor)
      return scaled
    }

    // 元素分组
    const elementStart = this.pos
    let symbol = this.raw[this.pos]
    this.pos++
    if (this.pos < this.raw.length && isLower(this.peek())) {
      symbol += this.peek()
      this.pos++
    }
    this.tokens.push({ kind: 'element', text: symbol, index: elementStart })
    const sub = this.trySubscript()
    if (sub === null) return null
    return { [symbol]: sub }
  }

  /** 读取可选下标；遇到语法错误返回 null，无下标时返回 1 */
  private trySubscript(): number | null {
    if (this.pos >= this.raw.length || !isDigit(this.peek())) return 1
    const start = this.pos
    while (this.pos < this.raw.length && isDigit(this.peek())) this.pos++
    const text = this.raw.slice(start, this.pos)
    this.tokens.push({ kind: 'subscript', text, index: start })
    if (text === '0' || (text.length > 1 && text[0] === '0')) {
      this.fail(start, text.length, '下标不能为 0，也不允许前导 0')
      return null
    }
    return Number(text)
  }
}

/**
 * 解析分子式，支持：
 * - 元素符号（大写开头，可选一个小写字母）与下标，如 H2O、CO2
 * - 圆括号组合与括号下标，如 Ca(OH)2、Fe2(SO4)3
 * 式子写到一半时返回已解析部分的原子数，并在 error 中指出不完整的位置。
 */
export function parseFormula(raw: string): ParsedFormula {
  return new Parser(raw).parse()
}

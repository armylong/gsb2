// 纯文本写法（约定）：
//   数字/字母直接写；+ - * ( ) 为普通符号（× ÷ 在界面展示，文本里用 * /）
//   乘方：a^b
//   分数：a/b（与 ^ 同级，左结合）
//   分数的分子/分母里若出现 + - * / ^ 等运算，自动加括号区分，如 (a+b)/(c-d)
//   括号原样保留
// 解析失败会带位置抛 ParseError，调用方保留原式并提示位置。

import {
  RowNode,
  MathNode,
  fraction,
  paren,
  power,
  row,
  text,
} from './mathModel'

// ---------- 序列化 ----------
//
// 规则（约定，尽量少加括号，但绝不改变结构语义）：
//   1. 字符块原样输出；括号节点输出 (row)
//   2. 乘方 base^exp、分数 num/den：
//      - 槽里是多节点 row（槽内有运算）→ 整体加括号
//      - 槽里是单个结构节点且优先级不够 → 加保护括号
//   3. 普通 row 内，结构节点按前一个运算符的优先级决定是否加保护括号

const PREC_TEXT = 4
const PREC_PAREN = 4
const PREC_POWER = 3
const PREC_FRACTION = 2
const PREC_MUL = 1
const PREC_ADD = 0

function nodePrec(n: MathNode): number {
  switch (n.kind) {
    case 'text':
      return PREC_TEXT
    case 'paren':
      return PREC_PAREN
    case 'power':
      return PREC_POWER
    case 'fraction':
      return PREC_FRACTION
  }
}

function opPrec(ch: string): number {
  if (ch === '+' || ch === '-') return PREC_ADD
  if (ch === '*') return PREC_MUL
  if (ch === '/') return PREC_FRACTION
  if (ch === '^') return PREC_POWER
  return PREC_ADD
}

function wrapIf(node: MathNode, bare: string, required: number): string {
  return nodePrec(node) < required ? `(${bare})` : bare
}

/** 结构节点的裸形式（不含 row 级别的保护括号） */
function emitBare(n: MathNode): string {
  switch (n.kind) {
    case 'text':
      return n.value
    case 'paren':
      return `(${emitRow(n.children, PREC_ADD)})`
    case 'power':
      return `${emitSlot(n.base, PREC_POWER)}^${emitSlot(n.exponent, PREC_POWER)}`
    case 'fraction':
      return `${emitSlot(n.numerator, PREC_FRACTION)}/${emitSlot(n.denominator, PREC_FRACTION)}`
  }
}

/** 结构槽位输出：多节点加括号；单节点按槽位所需优先级保护 */
function emitSlot(r: RowNode, parentPrec: number): string {
  if (r.children.length === 0) return ''
  if (r.children.length > 1) return `(${emitRow(r, PREC_ADD)})`
  const only = r.children[0]
  // 单个 paren 节点本身已带括号，无需再按优先级包
  if (only.kind === 'paren') return emitBare(only)
  return wrapIf(only, emitBare(only), parentPrec + 1)
}

/** 普通 row：结构节点看前一个运算符决定保护括号；行首节点不需要保护 */
function emitRow(r: RowNode, minPrec: number): string {
  const parts: string[] = []
  r.children.forEach((n, i) => {
    if (i === 0) {
      parts.push(wrapIf(n, emitBare(n), minPrec))
      return
    }
    if (n.kind === 'text' || n.kind === 'paren') {
      parts.push(emitBare(n))
      return
    }
    const prev = r.children[i - 1]
    const required = prev.kind === 'text' ? opPrec(prev.value[prev.value.length - 1]) : nodePrec(prev)
    parts.push(wrapIf(n, emitBare(n), required))
  })
  return parts.join('')
}

export function serialize(doc: RowNode): string {
  return emitRow(doc, PREC_ADD)
}

// ---------- 解析 ----------

export interface ParseError {
  message: string
  position: number // 0-based，出错字符下标；结尾错误为 input.length
  length: number // 出错片段长度（通常 1）
}

class ParseErrorImpl extends Error {
  position: number
  length: number
  constructor(message: string, position: number, length = 1) {
    super(message)
    this.position = position
    this.length = length
  }
}

interface Token {
  value: string
  start: number
  end: number
}

const SYMBOLS = new Set(['+', '-', '*', '/', '^', '(', ')'])

function tokenize(input: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < input.length) {
    const ch = input[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++
      continue
    }
    if (SYMBOLS.has(ch)) {
      tokens.push({ value: ch, start: i, end: i + 1 })
      i++
      continue
    }
    if (/[0-9]/.test(ch)) {
      // 数字块：连续数字（含小数点）
      const start = i
      i++
      while (i < input.length && /[0-9.]/.test(input[i])) i++
      tokens.push({ value: input.slice(start, i), start, end: i })
      continue
    }
    if (/[A-Za-z]/.test(ch)) {
      // 字母单字成块，避免 n1 粘连
      tokens.push({ value: ch, start: i, end: i + 1 })
      i++
      continue
    }
    throw new ParseErrorImpl(`不认识的字符 “${ch}”`, i)
  }
  return tokens
}

class Parser {
  private pos = 0
  constructor(private tokens: Token[]) {}

  private peek(): Token | undefined {
    return this.tokens[this.pos]
  }

  private next(): Token {
    const t = this.tokens[this.pos]
    if (!t) throw new ParseErrorImpl('式子在这里结束了，但后面还缺内容', this.lastEnd())
    this.pos++
    return t
  }

  private lastEnd(): number {
    const t = this.tokens[this.tokens.length - 1]
    return t ? t.end : 0
  }

  private isSymbol(v: string): boolean {
    const t = this.peek()
    return !!t && t.value === v
  }

  // row := add
  parseRow(): RowNode {
    const r = this.parseAdd()
    if (this.pos !== this.tokens.length) {
      const t = this.tokens[this.pos]
      throw new ParseErrorImpl(`多出来的符号 “${t.value}”`, t.start, t.end - t.start)
    }
    return r
  }

  // add := mul (('+'|'-') mul)*
  private parseAdd(): RowNode {
    const children: MathNode[] = [...this.parseMul().children]
    while (this.isSymbol('+') || this.isSymbol('-')) {
      const op = this.next()
      const rhs = this.parseMul()
      if (rhs.children.length === 0) {
        throw new ParseErrorImpl(`运算符 “${op.value}” 右边缺内容`, op.start, 1)
      }
      children.push(text(op.value), ...rhs.children)
    }
    return row(children)
  }

  // mul := postfix ('*' postfix)*
  private parseMul(): RowNode {
    const children: MathNode[] = [...this.parsePostfix().children]
    while (this.isSymbol('*')) {
      const op = this.next()
      const rhs = this.parsePostfix()
      if (rhs.children.length === 0) {
        throw new ParseErrorImpl('乘号 “*” 右边缺内容', op.start, 1)
      }
      children.push(text('*'), ...rhs.children)
    }
    return row(children)
  }

  // postfix := unary (('^'|'/') unary)*   —— ^ 与 / 同级、左结合
  // unary 可以是括号表达式，因此 (n+1) 整体能作为指数/分母
  private parsePostfix(): RowNode {
    let left = this.parseUnary()
    while (this.isSymbol('^') || this.isSymbol('/')) {
      const op = this.next()
      let right: RowNode
      try {
        right = this.parseUnary()
      } catch (e) {
        if (e instanceof ParseErrorImpl) {
          const label = op.value === '^' ? '指数' : '分母'
          throw new ParseErrorImpl(`“${op.value}” 后面缺${label}`, op.start, 1)
        }
        throw e
      }
      if (right.children.length === 0) {
        const label = op.value === '^' ? '指数' : '分母'
        throw new ParseErrorImpl(`“${op.value}” 后面缺${label}`, op.start, 1)
      }
      if (op.value === '^') {
        left = row([power(left, right)])
      } else {
        left = row([fraction(left, right)])
      }
    }
    return left
  }

  // unary := atom | '(' add ')'
  // 括号只包了一个结构节点时，剥掉冗余 paren，保证导出再导入同构
  private parseUnary(): RowNode {
    const t = this.peek()
    if (!t) {
      throw new ParseErrorImpl('这里缺一个数字、字母或括号', this.lastEnd())
    }
    if (t.value === '(') {
      this.next()
      const inner = this.parseAdd()
      const close = this.peek()
      if (!close) {
        throw new ParseErrorImpl('括号没有闭合，缺 “)”', t.start, 1)
      }
      if (close.value !== ')') {
        throw new ParseErrorImpl(
          `括号里这里不该出现 “${close.value}”，可能缺 “)”`,
          close.start,
          close.end - close.start,
        )
      }
      this.next()
      // 括号里只有一个节点时剥掉冗余 paren，保证导出再导入同构
      if (inner.children.length === 1) return row([inner.children[0]])
      return row([paren(inner)])
    }
    if (t.value === ')') {
      throw new ParseErrorImpl('多出来的右括号 “)”', t.start, 1)
    }
    if (['+', '-', '*', '/', '^'].includes(t.value)) {
      throw new ParseErrorImpl(`运算符 “${t.value}” 前面缺内容`, t.start, 1)
    }
    this.next()
    return row([text(t.value)])
  }
}

export function parseText(input: string): RowNode {
  const tokens = tokenize(input)
  if (tokens.length === 0) {
    throw { message: '内容是空的', position: 0, length: input.length || 1 } satisfies ParseError
  }
  try {
    return new Parser(tokens).parseRow()
  } catch (e) {
    if (e instanceof ParseErrorImpl) {
      throw { message: e.message, position: e.position, length: e.length } satisfies ParseError
    }
    throw e
  }
}

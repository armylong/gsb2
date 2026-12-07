import type { Addr, ExprNode, ParseResult, Ref } from './types'
import { inBounds } from './address'

class ParseFailure extends Error {}

/** 把文本解析成公式或常量。isFormula = 以 '=' 开头 */
export function parseFormula(raw: string): ParseResult {
  const text = raw.trim()
  if (text === '') return { ok: true, ast: { kind: 'num', value: 0, text: '' }, isFormula: false }
  if (!text.startsWith('=')) {
    const n = Number(text)
    if (!Number.isFinite(n)) return { ok: false, error: `不是数字：${text}` }
    return { ok: true, ast: { kind: 'num', value: n, text }, isFormula: false }
  }
  try {
    const ast = parseExpr(text.slice(1), 0).node
    return { ok: true, ast, isFormula: true }
  } catch (e) {
    return { ok: false, error: e instanceof ParseFailure ? e.message : '公式无法解析' }
  }
}

interface Cursor {
  s: string
  i: number
}
interface Parsed {
  node: ExprNode
  next: number
}

function parseExpr(src: string, i: number): Parsed {
  let cur: Parsed = parseTerm(src, i)
  let node = cur.node
  let next = cur.next
  for (;;) {
    const ch = skipSpace(src, next)
    if (src[ch] === '+' || src[ch] === '-') {
      const op = src[ch] as '+' | '-'
      const rhs = parseTerm(src, ch + 1)
      node = { kind: 'binary', op, left: node, right: rhs.node }
      next = rhs.next
    } else {
      break
    }
  }
  return { node, next }
}

function parseTerm(src: string, i: number): Parsed {
  let cur: Parsed = parseUnary(src, i)
  let node = cur.node
  let next = cur.next
  for (;;) {
    const ch = skipSpace(src, next)
    if (src[ch] === '*' || src[ch] === '/') {
      const op = src[ch] as '*' | '/'
      const rhs = parseUnary(src, ch + 1)
      node = { kind: 'binary', op, left: node, right: rhs.node }
      next = rhs.next
    } else {
      break
    }
  }
  return { node, next }
}

function parseUnary(src: string, i: number): Parsed {
  const ch = skipSpace(src, i)
  if (src[ch] === '-') {
    const inner = parseUnary(src, ch + 1)
    return { node: { kind: 'unary', op: '-', operand: inner.node }, next: inner.next }
  }
  if (src[ch] === '+') {
    return parseUnary(src, ch + 1)
  }
  return parseAtom(src, i)
}

function parseAtom(src: string, i: number): Parsed {
  const ch = skipSpace(src, i)
  if (ch >= src.length) throw new ParseFailure('公式不完整')
  if (src[ch] === '(') {
    const inner = parseExpr(src, ch + 1)
    const close = skipSpace(src, inner.next)
    if (src[close] !== ')') throw new ParseFailure('缺少右括号')
    return { node: inner.node, next: close + 1 }
  }
  if (/[0-9.]/.test(src[ch])) {
    const m = /^[0-9]+(\.[0-9]+)?/.exec(src.slice(ch))
    if (!m) throw new ParseFailure('数字格式不对')
    return { node: { kind: 'num', value: Number(m[0]), text: m[0] }, next: ch + m[0].length }
  }
  const refLike = /^[$]?[A-Za-z]+[$]?[0-9]+/.exec(src.slice(ch))
  if (refLike) {
    const after = refLike[0].length + ch
    if (src[after] === ':' && src[after + 1] !== '=') {
      const end = /^[$]?[A-Za-z]+[$]?[0-9]+/.exec(src.slice(after + 1))
      if (!end) throw new ParseFailure('范围右侧地址不完整')
      const ref = makeRange(refLike[0], end[0])
      return { node: { kind: 'ref', ref }, next: after + 1 + end[0].length }
    }
    const ref = makeCell(refLike[0])
    return { node: { kind: 'ref', ref }, next: after }
  }
  const name = /^([A-Za-z]+)\s*\(/i.exec(src.slice(ch))
  if (name) {
    const fn = name[1].toUpperCase()
    if (fn !== 'SUM') throw new ParseFailure(`不支持的函数：${name[1]}（本练习只认 SUM）`)
    const args: ExprNode[] = []
    let p = ch + name[0].length
    for (;;) {
      p = skipSpace(src, p)
      if (src[p] === ')') {
        if (args.length === 0) throw new ParseFailure('SUM 至少要有一个参数')
        return { node: { kind: 'call', name: 'SUM', args }, next: p + 1 }
      }
      const arg = parseExpr(src, p)
      args.push(arg.node)
      p = skipSpace(src, arg.next)
      if (src[p] === ',') {
        p++
        continue
      }
      if (src[p] === ')') {
        return { node: { kind: 'call', name: 'SUM', args }, next: p + 1 }
      }
      throw new ParseFailure('SUM 参数之间缺少逗号，或缺少右括号')
    }
  }
  throw new ParseFailure(`看不懂的内容：${src.slice(ch, ch + 6)}`)
}

function skipSpace(src: string, i: number): number {
  while (i < src.length && /\s/.test(src[i])) i++
  return i
}

function splitRef(text: string): { absCol: boolean; col: number; absRow: boolean; row: number } {
  const m = /^([$]?)([A-Za-z]+)([$]?)([0-9]+)$/.exec(text)
  if (!m) throw new ParseFailure(`地址写法不对：${text}`)
  let col = 0
  for (const ch of m[2].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64)
  const row = Number(m[4])
  const addr: Addr = { r: row, c: col }
  if (!inBounds(addr)) throw new ParseFailure(`地址超出练习纸范围：${text}`)
  return { absCol: m[1] === '$', col, absRow: m[3] === '$', row }
}

function makeCell(text: string): Ref {
  const p = splitRef(text)
  return {
    kind: 'cell',
    addr: { r: p.row, c: p.col },
    absRow: p.absRow,
    absCol: p.absCol,
    text,
  }
}

function makeRange(startText: string, endText: string): Ref {
  const a = splitRef(startText)
  const b = splitRef(endText)
  return {
    kind: 'range',
    start: { r: a.row, c: a.col },
    end: { r: b.row, c: b.col },
    absStartRow: a.absRow,
    absStartCol: a.absCol,
    absEndRow: b.absRow,
    absEndCol: b.absCol,
    text: `${startText}:${endText}`,
  }
}

/** 收集公式用到的所有引用（含范围里每个格子） */
export function collectRefs(ast: ExprNode): Ref[] {
  const out: Ref[] = []
  walk(ast, (n) => {
    if (n.kind === 'ref') out.push(n.ref)
  })
  return out
}

export function walk(node: ExprNode, fn: (n: ExprNode) => void): void {
  fn(node)
  switch (node.kind) {
    case 'unary':
      walk(node.operand, fn)
      break
    case 'binary':
      walk(node.left, fn)
      walk(node.right, fn)
      break
    case 'call':
      for (const a of node.args) walk(a, fn)
      break
    default:
      break
  }
}

/** 范围展开成格子列表 */
export function expandRange(ref: Ref): Addr[] {
  const out: Addr[] = []
  if (ref.kind !== 'range') return out
  const r1 = Math.min(ref.start.r, ref.end.r)
  const r2 = Math.max(ref.start.r, ref.end.r)
  const c1 = Math.min(ref.start.c, ref.end.c)
  const c2 = Math.max(ref.start.c, ref.end.c)
  for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) out.push({ r, c })
  return out
}

export type { Cursor }

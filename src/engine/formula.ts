import type { Addr, ExprNode, Ref } from './types'
import { addrName, colName, inBounds } from './address'
import { expandRange } from './parser'

export function refToText(ref: Ref): string {
  if (ref.kind === 'cell') {
    return `${ref.absCol ? '$' : ''}${colName(ref.addr.c)}${ref.absRow ? '$' : ''}${ref.addr.r}`
  }
  const start = `${ref.absStartCol ? '$' : ''}${colName(ref.start.c)}${ref.absStartRow ? '$' : ''}${ref.start.r}`
  const end = `${ref.absEndCol ? '$' : ''}${colName(ref.end.c)}${ref.absEndRow ? '$' : ''}${ref.end.r}`
  return `${start}:${end}`
}

const PREC = { plus: 1, mul: 2, unary: 3, atom: 4 } as const

function nodePrec(n: ExprNode): number {
  switch (n.kind) {
    case 'binary':
      return n.op === '+' || n.op === '-' ? PREC.plus : PREC.mul
    case 'unary':
      return PREC.unary
    default:
      return PREC.atom
  }
}

export function serializeAst(node: ExprNode, parentPrec = 0): string {
  let out: string
  switch (node.kind) {
    case 'num':
      out = node.text === '' ? '0' : node.text
      break
    case 'ref':
      out = refToText(node.ref)
      break
    case 'unary': {
      const inner = serializeAst(node.operand, PREC.unary)
      out = `-${inner}`
      if (PREC.unary < parentPrec || node.operand.kind === 'unary') {
        // 连续负号无需额外括号；由外层判断即可
      }
      break
    }
    case 'binary': {
      const myPrec = nodePrec(node)
      const left = serializeAst(node.left, myPrec)
      const right = serializeAst(node.right, myPrec + 1)
      out = `${left}${node.op}${right}`
      break
    }
    case 'call': {
      out = `SUM(${node.args.map((a) => serializeAst(a, 0)).join(',')})`
      break
    }
  }
  return nodePrec(node) < parentPrec && node.kind !== 'unary' ? `(${out})` : out
}

export function formulaText(node: ExprNode): string {
  return `=${serializeAst(node)}`
}

export interface RefOccurrence {
  index: number
  ref: Ref
  text: string
}

/** 按语法树出现顺序编号，fill 预览里的锁定演练用这个编号 */
export function refOccurrences(node: ExprNode): RefOccurrence[] {
  const out: RefOccurrence[] = []
  walk(node)
  function walk(n: ExprNode) {
    switch (n.kind) {
      case 'ref':
        out.push({ index: out.length, ref: n.ref, text: refToText(n.ref) })
        break
      case 'unary':
        walk(n.operand)
        break
      case 'binary':
        walk(n.left)
        walk(n.right)
        break
      case 'call':
        for (const a of n.args) walk(a)
        break
      default:
        break
    }
  }
  return out
}

export interface RefLockOverride {
  absRow: boolean
  absCol: boolean
}

export class OutOfSheetError extends Error {
  refText: string
  constructor(refText: string) {
    super(`引用 ${refText} 会越过纸面边`)
    this.refText = refText
  }
}

/**
 * 把公式按 (dr, dc) 平移。固定行/列的引用不移动。
 * overrides 以 occurrence index 为键，用于预览“锁定演练”。
 */
export function translateAst(
  node: ExprNode,
  dr: number,
  dc: number,
  overrides?: Map<number, RefLockOverride>,
): ExprNode {
  let occ = 0
  function go(n: ExprNode): ExprNode {
    switch (n.kind) {
      case 'num':
        return { ...n, text: n.text }
      case 'unary':
        return { kind: 'unary', op: n.op, operand: go(n.operand) }
      case 'binary':
        return { kind: 'binary', op: n.op, left: go(n.left), right: go(n.right) }
      case 'call':
        return { kind: 'call', name: n.name, args: n.args.map(go) }
      case 'ref': {
        const idx = occ++
        const ov = overrides?.get(idx)
        const absRow = ov ? ov.absRow : getCellAbsRow(n.ref)
        const absCol = ov ? ov.absCol : getCellAbsCol(n.ref)
        return { kind: 'ref', ref: translateRef(n.ref, dr, dc, absRow, absCol) }
      }
    }
  }
  return go(node)
}

function getCellAbsRow(ref: Ref): boolean {
  return ref.kind === 'cell' ? ref.absRow : ref.absStartRow
}
function getCellAbsCol(ref: Ref): boolean {
  return ref.kind === 'cell' ? ref.absCol : ref.absStartCol
}

function translateRef(
  ref: Ref,
  dr: number,
  dc: number,
  cellAbsRow: boolean,
  cellAbsCol: boolean,
): Ref {
  if (ref.kind === 'cell') {
    const addr: Addr = {
      r: cellAbsRow ? ref.addr.r : ref.addr.r + dr,
      c: cellAbsCol ? ref.addr.c : ref.addr.c + dc,
    }
    const next: Ref = { kind: 'cell', addr, absRow: cellAbsRow, absCol: cellAbsCol, text: '' }
    if (!inBounds(addr)) throw new OutOfSheetError(refToText(next))
    next.text = refToText(next)
    return next
  }
  const start: Addr = {
    r: ref.absStartRow ? ref.start.r : ref.start.r + dr,
    c: ref.absStartCol ? ref.start.c : ref.start.c + dc,
  }
  const end: Addr = {
    r: ref.absEndRow ? ref.end.r : ref.end.r + dr,
    c: ref.absEndCol ? ref.end.c : ref.end.c + dc,
  }
  const next: Ref = {
    kind: 'range',
    start,
    end,
    absStartRow: ref.absStartRow,
    absStartCol: ref.absStartCol,
    absEndRow: ref.absEndRow,
    absEndCol: ref.absEndCol,
    text: '',
  }
  if (!inBounds(start) || !inBounds(end)) throw new OutOfSheetError(refToText(next))
  next.text = refToText(next)
  return next
}

/** 展开引用覆盖的所有格子；单元格为空也算 */
export function referencedAddrs(node: ExprNode): Addr[] {
  const out: Addr[] = []
  const seen = new Set<string>()
  walk(node)
  function walk(n: ExprNode) {
    switch (n.kind) {
      case 'ref': {
        const list = n.ref.kind === 'cell' ? [n.ref.addr] : expandRange(n.ref)
        for (const a of list) {
          const k = addrName(a)
          if (!seen.has(k)) {
            seen.add(k)
            out.push(a)
          }
        }
        break
      }
      case 'unary':
        walk(n.operand)
        break
      case 'binary':
        walk(n.left)
        walk(n.right)
        break
      case 'call':
        for (const a of n.args) walk(a)
        break
      default:
        break
    }
  }
  return out
}

/** 只取单元格引用（不展开范围），用于显示高亮分组 */
export function directRefs(node: ExprNode): Ref[] {
  const out: Ref[] = []
  function walk(n: ExprNode) {
    switch (n.kind) {
      case 'ref':
        out.push(n.ref)
        break
      case 'unary':
        walk(n.operand)
        break
      case 'binary':
        walk(n.left)
        walk(n.right)
        break
      case 'call':
        for (const a of n.args) walk(a)
        break
      default:
        break
    }
  }
  walk(node)
  return out
}

/** 按出现顺序改写某一引用的固定方式；范围会同时作用于两个角 */
export function setRefAnchor(
  node: ExprNode,
  index: number,
  absRow: boolean,
  absCol: boolean,
): ExprNode {
  let occ = 0
  function go(n: ExprNode): ExprNode {
    switch (n.kind) {
      case 'num':
        return n
      case 'unary':
        return { kind: 'unary', op: n.op, operand: go(n.operand) }
      case 'binary':
        return { kind: 'binary', op: n.op, left: go(n.left), right: go(n.right) }
      case 'call':
        return { kind: 'call', name: n.name, args: n.args.map(go) }
      case 'ref': {
        if (occ++ !== index) return n
        if (n.ref.kind === 'cell') {
          const next: Ref = {
            kind: 'cell',
            addr: n.ref.addr,
            absRow,
            absCol,
            text: '',
          }
          next.text = refToText(next)
          return { kind: 'ref', ref: next }
        }
        const next: Ref = {
          kind: 'range',
          start: n.ref.start,
          end: n.ref.end,
          absStartRow: absRow,
          absStartCol: absCol,
          absEndRow: absRow,
          absEndCol: absCol,
          text: '',
        }
        next.text = refToText(next)
        return { kind: 'ref', ref: next }
      }
    }
  }
  return go(node)
}

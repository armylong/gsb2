/** 列号从 1 开始：A=1, B=2 … Z=26, AA=27 */
export interface Addr {
  r: number
  c: number
}

export const ROWS = 26
export const COLS = 12

/** 固定标记的数量：0 = 相对，1 = 固定行 ($2)，2 = 固定列 ($A)，3 = 两者都固定 */
export type Anchor = 0 | 1 | 2 | 3

export interface CellRef {
  kind: 'cell'
  addr: Addr
  absRow: boolean
  absCol: boolean
  text: string
}

export interface RangeRef {
  kind: 'range'
  start: Addr
  end: Addr
  absStartRow: boolean
  absStartCol: boolean
  absEndRow: boolean
  absEndCol: boolean
  text: string
}

export type Ref = CellRef | RangeRef

export interface NumberNode {
  kind: 'num'
  value: number
  text: string
}
export interface RefNode {
  kind: 'ref'
  ref: Ref
}
export interface NegativeNode {
  kind: 'unary'
  op: '-'
  operand: ExprNode
}
export interface BinaryNode {
  kind: 'binary'
  op: '+' | '-' | '*' | '/'
  left: ExprNode
  right: ExprNode
}
export interface CallNode {
  kind: 'call'
  name: 'SUM'
  args: ExprNode[]
}
export type ExprNode = NumberNode | RefNode | NegativeNode | BinaryNode | CallNode

export type ParseResult =
  | { ok: true; ast: ExprNode; isFormula: boolean }
  | { ok: false; error: string }

export type EvalResult = { ok: true; value: number } | { ok: false; error: string }

export type CellKind = 'empty' | 'number' | 'text' | 'formula'

export interface CellValue {
  kind: CellKind
  /** 原始输入：'12'、'=A1+B1'，空串表示空格子；说明文字也原样保存 */
  raw: string
  ast?: ExprNode
  parseError?: string
  value?: number
  evalError?: string
  /** 循环引用时的环编号（从 1 开始）；非环成员为 undefined */
  cycleId?: number
  /** 依赖了环，但自己不在环上 */
  blockedByCycle?: boolean
}

export type Sheet = Map<string, CellValue>

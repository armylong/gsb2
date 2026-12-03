// 数学式文档模型
// Row = 一层式子，children 里可以是字符块、分数、乘方、括号
// 所有结构节点都带 id；光标/选区用路径定位，不持有节点引用

let idCounter = 0
export function nextId(): string {
  idCounter += 1
  return `n${idCounter}`
}

export interface TextNode {
  id: string
  kind: 'text'
  value: string
}

export interface FractionNode {
  id: string
  kind: 'fraction'
  numerator: RowNode
  denominator: RowNode
}

export interface PowerNode {
  id: string
  kind: 'power'
  base: RowNode
  exponent: RowNode
}

export interface ParenNode {
  id: string
  kind: 'paren'
  children: RowNode
}

export type MathNode = TextNode | FractionNode | PowerNode | ParenNode
export type NodeKind = MathNode['kind']
export type SlotName = 'numerator' | 'denominator' | 'base' | 'exponent' | 'children'

export interface RowNode {
  id: string
  kind: 'row'
  children: MathNode[]
}

export function text(value: string): TextNode {
  return { id: nextId(), kind: 'text', value }
}

export function row(children: MathNode[] = []): RowNode {
  return { id: nextId(), kind: 'row', children }
}

export function fraction(numerator: RowNode = row(), denominator: RowNode = row()): FractionNode {
  return { id: nextId(), kind: 'fraction', numerator, denominator }
}

export function power(base: RowNode = row(), exponent: RowNode = row()): PowerNode {
  return { id: nextId(), kind: 'power', base, exponent }
}

export function paren(children: RowNode = row()): ParenNode {
  return { id: nextId(), kind: 'paren', children }
}

export function emptyDoc(): RowNode {
  return row()
}

// ---- 路径 ----
// path: [父row中结构节点的下标 number, 槽位名 SlotName, 下标, 槽位名, ...]
// 根 row 的 path 为 []
export type PathStep = number | SlotName

export function slotOf(node: MathNode, slot: SlotName): RowNode {
  switch (node.kind) {
    case 'fraction':
      return slot === 'denominator' ? node.denominator : node.numerator
    case 'power':
      return slot === 'exponent' ? node.exponent : node.base
    case 'paren':
      return node.children
    case 'text':
      throw new Error('text node has no slots')
  }
}

/** 沿路径取 row */
export function rowAt(doc: RowNode, path: PathStep[]): RowNode {
  let cur: RowNode = doc
  for (let i = 0; i < path.length; i += 2) {
    const childIndex = path[i] as number
    const slot = path[i + 1] as SlotName
    const node = cur.children[childIndex]
    if (!node || node.kind === 'text') throw new Error(`bad cursor path: ${JSON.stringify(path)}`)
    cur = slotOf(node, slot)
  }
  return cur
}

/** 深拷贝（重新生成 id，保证粘贴/撤销快照互不串扰） */
export function cloneDoc(doc: RowNode): RowNode {
  const cloneNode = (n: MathNode): MathNode => {
    switch (n.kind) {
      case 'text':
        return text(n.value)
      case 'fraction':
        return fraction(cloneRow(n.numerator), cloneRow(n.denominator))
      case 'power':
        return power(cloneRow(n.base), cloneRow(n.exponent))
      case 'paren':
        return paren(cloneRow(n.children))
    }
  }
  const cloneRow = (r: RowNode): RowNode => row(r.children.map(cloneNode))
  return cloneRow(doc)
}

/** 光标：定位到某个 row，index 是该 row children 的间隙下标 0..children.length */
export interface Cursor {
  path: PathStep[]
  index: number
}

/** 选区：同一 row 内的两个间隙 */
export interface Selection {
  anchor: Cursor
  focus: Cursor
}

export function sameRowPath(a: PathStep[], b: PathStep[]): boolean {
  if (a.length !== b.length) return false
  return a.every((v, i) => v === b[i])
}

export function sameRow(a: Cursor, b: Cursor): boolean {
  return sameRowPath(a.path, b.path)
}

export function compareCursor(a: Cursor, b: Cursor): number {
  const len = Math.min(a.path.length, b.path.length)
  for (let i = 0; i < len; i++) {
    if (a.path[i] !== b.path[i]) {
      const av = typeof a.path[i] === 'number' ? (a.path[i] as number) : 0
      const bv = typeof b.path[i] === 'number' ? (b.path[i] as number) : 0
      return av - bv
    }
  }
  if (a.path.length !== b.path.length) return a.path.length - b.path.length
  return a.index - b.index
}

export function normalizeSelection(sel: Selection): { start: Cursor; end: Cursor } {
  return compareCursor(sel.anchor, sel.focus) <= 0
    ? { start: sel.anchor, end: sel.focus }
    : { start: sel.focus, end: sel.anchor }
}

export function sameCursor(a: Cursor, b: Cursor): boolean {
  return a.index === b.index && sameRowPath(a.path, b.path)
}

export function sameSelection(a: Selection | null, b: Selection | null): boolean {
  if (a === null || b === null) return a === b
  return (
    (sameCursor(a.anchor, b.anchor) && sameCursor(a.focus, b.focus)) ||
    (sameCursor(a.anchor, b.focus) && sameCursor(a.focus, b.anchor))
  )
}

/** 不可变更新：替换 path 指向的 row，返回新 doc */
export function updateRowAt(doc: RowNode, path: PathStep[], updater: (r: RowNode) => RowNode): RowNode {
  if (path.length === 0) return updater(doc)
  const [childIndex, slot, ...rest] = path
  const idx = childIndex as number
  const slotName = slot as SlotName
  const newChildren = doc.children.map((child, i): MathNode => {
    if (i !== idx || child.kind === 'text') return child
    const updateSlot = (r: RowNode): RowNode => updateRowAt(r, rest, updater)
    switch (child.kind) {
      case 'fraction':
        return slotName === 'denominator'
          ? { ...child, denominator: updateSlot(child.denominator) }
          : { ...child, numerator: updateSlot(child.numerator) }
      case 'power':
        return slotName === 'exponent'
          ? { ...child, exponent: updateSlot(child.exponent) }
          : { ...child, base: updateSlot(child.base) }
      case 'paren':
        return { ...child, children: updateSlot(child.children) }
    }
  })
  return { ...doc, children: newChildren }
}

/** row 是否没有任何可见内容（空槽判定；根 row 允许空） */
export function isEmptyRow(r: RowNode): boolean {
  return r.children.length === 0
}

/** 整棵树是否存在空槽；返回第一个空槽的路径，没有则 null（根 row 为空不算未完成） */
export function findEmptySlot(doc: RowNode): PathStep[] | null {
  const walk = (r: RowNode, path: PathStep[]): PathStep[] | null => {
    if (path.length > 0 && r.children.length === 0) return path
    for (let i = 0; i < r.children.length; i++) {
      const n = r.children[i]
      if (n.kind === 'text') continue
      const entries: [SlotName, RowNode][] =
        n.kind === 'fraction'
          ? [
              ['numerator', n.numerator],
              ['denominator', n.denominator],
            ]
          : n.kind === 'power'
            ? [
                ['base', n.base],
                ['exponent', n.exponent],
              ]
            : [['children', n.children]]
      for (const [slotName, slotRow] of entries) {
        const found = walk(slotRow, [...path, i, slotName])
        if (found) return found
      }
    }
    return null
  }
  return walk(doc, [])
}

/** 纯展示用的朴素拼接（导出走 serializer，这里只给调试用） */
export function rowDebugText(r: RowNode): string {
  return r.children
    .map((n) => {
      if (n.kind === 'text') return n.value
      if (n.kind === 'fraction') return `(${rowDebugText(n.numerator)})/(${rowDebugText(n.denominator)})`
      if (n.kind === 'power') return `(${rowDebugText(n.base)})^(${rowDebugText(n.exponent)})`
      return `(${rowDebugText(n.children)})`
    })
    .join('')
}

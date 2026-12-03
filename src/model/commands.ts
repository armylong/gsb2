// 编辑命令：所有对 doc 的修改都经这里，统一产出 { doc, cursor, selection }
import {
  Cursor,
  MathNode,
  PathStep,
  RowNode,
  Selection,
  SlotName,
  cloneDoc,
  compareCursor,
  fraction,
  isEmptyRow,
  normalizeSelection,
  paren,
  power,
  row,
  rowAt,
  sameRow,
  slotOf,
  text,
  updateRowAt,
} from './mathModel'

export interface EditorState {
  doc: RowNode
  cursor: Cursor
  selection: Selection | null
}

export type StructureKind = 'fraction' | 'power' | 'paren'

// ---------- 基础工具 ----------

export function replaceRow(state: EditorState, path: PathStep[], newRow: RowNode, cursor: Cursor, selection: Selection | null = null): EditorState {
  const doc = path.length === 0 ? newRow : updateRowAt(state.doc, path, () => newRow)
  return { doc, cursor, selection }
}

function removeSelected(state: EditorState): { state: EditorState; removed: MathNode[] } {
  if (!state.selection) return { state, removed: [] }
  const { start, end } = normalizeSelection(state.selection)
  if (!sameRow(start, end) || start.index === end.index) {
    return { state: { ...state, selection: null }, removed: [] }
  }
  const r = rowAt(state.doc, start.path)
  const removed = r.children.slice(start.index, end.index)
  const children = [...r.children.slice(0, start.index), ...r.children.slice(end.index)]
  const cursor: Cursor = { path: start.path, index: start.index }
  return {
    state: replaceRow(state, start.path, row(children), cursor, null),
    removed,
  }
}

/** 把若干节点插进当前光标所在 row */
function insertAt(state: EditorState, cursor: Cursor, nodes: MathNode[]): EditorState {
  const r = rowAt(state.doc, cursor.path)
  const children = [...r.children.slice(0, cursor.index), ...nodes, ...r.children.slice(cursor.index)]
  const next: Cursor = { path: cursor.path, index: cursor.index + nodes.length }
  return replaceRow(state, cursor.path, row(children), next, null)
}

// ---------- 文本输入 ----------

const ALLOWED_CHARS = new Set('0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ+-*()')

export function isInputChar(ch: string): boolean {
  return ALLOWED_CHARS.has(ch)
}

export function insertText(state: EditorState, raw: string): EditorState {
  const ch = raw === '×' ? '*' : raw
  if (!isInputChar(ch)) return state
  const cleared = removeSelected(state).state
  // 与相邻 text 合并，保证 row 里不会出现两个紧挨着的 text 节点
  const r = rowAt(cleared.doc, cleared.cursor.path)
  const prev = r.children[cleared.cursor.index - 1]
  if (prev && prev.kind === 'text') {
    const merged = text(prev.value + ch)
    const children = r.children.map((n, i) => (i === cleared.cursor.index - 1 ? merged : n))
    return replaceRow(cleared, cleared.cursor.path, row(children), {
      path: cleared.cursor.path,
      index: cleared.cursor.index,
    })
  }
  return insertAt(cleared, cleared.cursor, [text(ch)])
}

// ---------- 结构插入（工具栏 / 快捷键） ----------

/** 在光标处插入结构；若有同层选区，选区内容成为结构的第一个槽 */
export function insertStructure(state: EditorState, kind: StructureKind): EditorState {
  const { state: cleared, removed } = removeSelected(state)
  const cursorAt = cleared.cursor
  const make = (): { node: MathNode; target: Cursor } => {
    const content = removed.length ? row(removed) : row()
    if (kind === 'fraction') {
      const node = fraction(content, row())
      // 有选区内容 → 进分母（继续填另一半）；没有 → 进分子
      const target: Cursor = removed.length
        ? { path: [...cursorAt.path, cursorAt.index, 'denominator'], index: 0 }
        : { path: [...cursorAt.path, cursorAt.index, 'numerator'], index: 0 }
      return { node, target }
    }
    if (kind === 'power') {
      const node = power(content, row())
      const target: Cursor = { path: [...cursorAt.path, cursorAt.index, 'exponent'], index: 0 }
      return { node, target }
    }
    const node = paren(content)
    const target: Cursor = {
      path: [...cursorAt.path, cursorAt.index, 'children'],
      index: content.children.length,
    }
    return { node, target }
  }
  const { node, target } = make()
  const inserted = insertAt(cleared, cursorAt, [node])
  return { ...inserted, cursor: target }
}

/** 把同层选区包进新结构（工具栏「包成分数/括号」走这里） */
export function wrapSelection(state: EditorState, kind: StructureKind): EditorState {
  if (!state.selection) return insertStructure(state, kind)
  const { start, end } = normalizeSelection(state.selection)
  if (!sameRow(start, end) || start.index === end.index) return insertStructure(state, kind)
  const r = rowAt(state.doc, start.path)
  const picked = r.children.slice(start.index, end.index)
  const rest = [...r.children.slice(0, start.index), ...r.children.slice(end.index)]
  let node: MathNode
  let target: Cursor
  if (kind === 'fraction') {
    node = fraction(row(picked), row())
    target = { path: [...start.path, start.index, 'denominator'], index: 0 }
  } else if (kind === 'power') {
    node = power(row(picked), row())
    target = { path: [...start.path, start.index, 'exponent'], index: 0 }
  } else {
    node = paren(row(picked))
    target = { path: [...start.path, start.index, 'children'], index: picked.length }
  }
  const children = [...rest.slice(0, start.index), node, ...rest.slice(start.index)]
  return replaceRow(state, start.path, row(children), target, null)
}

// ---------- 粘贴 ----------

export function insertNodes(state: EditorState, nodes: MathNode[]): EditorState {
  const cleared = removeSelected(state).state
  return insertAt(cleared, cleared.cursor, nodes)
}

// ---------- 删除 ----------

/** Backspace：删光标左边；结构空了会拆掉并把另一槽内容接回外层 */
export function backspace(state: EditorState): EditorState {
  if (state.selection) return removeSelected(state).state
  const { doc, cursor } = state
  const r = rowAt(doc, cursor.path)

  if (cursor.index > 0) {
    const left = r.children[cursor.index - 1]
    if (left.kind === 'text') {
      const value = left.value.slice(0, -1)
      const children = r.children.map((n, i): MathNode => (i === cursor.index - 1 ? text(value) : n)).filter((n) => !(n.kind === 'text' && n.value === ''))
      return replaceRow(state, cursor.path, row(children), { path: cursor.path, index: cursor.index - 1 })
    }
    // 结构节点：优先跳进它的最后一个可编辑槽，而不是直接拆掉
    const slot = lastSlot(left)
    if (slot) {
      const slotR = slotOf(left, slot as SlotName)
      return { ...state, cursor: { path: [...cursor.path, cursor.index - 1, slot], index: slotR.children.length } }
    }
  }

  // 光标在 row 开头：在槽内则尝试上退一层
  if (cursor.path.length > 0) return exitSlotBackward(state)
  return state
}

/** Delete（向前删） */
export function forwardDelete(state: EditorState): EditorState {
  if (state.selection) return removeSelected(state).state
  const { doc, cursor } = state
  const r = rowAt(doc, cursor.path)

  if (cursor.index < r.children.length) {
    const right = r.children[cursor.index]
    if (right.kind === 'text') {
      const value = right.value.slice(1)
      const children = r.children.map((n, i): MathNode => (i === cursor.index ? text(value) : n)).filter((n) => !(n.kind === 'text' && n.value === ''))
      return replaceRow(state, cursor.path, row(children), { path: cursor.path, index: cursor.index })
    }
    const slot = firstSlot(right)
    if (slot) {
      return { ...state, cursor: { path: [...cursor.path, cursor.index, slot], index: 0 } }
    }
  }
  if (cursor.path.length > 0) return exitSlotForward(state)
  return state
}

function firstSlot(n: MathNode): PathStep | null {
  switch (n.kind) {
    case 'fraction':
      return 'numerator'
    case 'power':
      return 'base'
    case 'paren':
      return 'children'
    default:
      return null
  }
}

function lastSlot(n: MathNode): PathStep | null {
  switch (n.kind) {
    case 'fraction':
      return 'denominator'
    case 'power':
      return 'exponent'
    case 'paren':
      return 'children'
    default:
      return null
  }
}

/** 拆掉一个结构节点，保留非空的槽内容（空槽丢弃；两槽都空则整节点消失） */
function dismantle(state: EditorState, parentPath: PathStep[], nodeIndex: number, keep: MathNode[][]): EditorState {
  const parent = rowAt(state.doc, parentPath)
  const flat = keep.flat()
  const children = [
    ...parent.children.slice(0, nodeIndex),
    ...flat,
    ...parent.children.slice(nodeIndex + 1),
  ]
  return replaceRow(state, parentPath, row(children), {
    path: parentPath,
    index: nodeIndex + flat.length,
  })
}

/** 在槽的开头按 Backspace：空结构拆掉并接上另一槽；非空则回到结构左侧 */
function exitSlotBackward(state: EditorState): EditorState {
  const { doc, cursor } = state
  // path 形如 [...父path, 节点下标, 槽位名]
  const parentPath = cursor.path.slice(0, -2)
  const nodeIndex = cursor.path[cursor.path.length - 2] as number
  const slot = cursor.path[cursor.path.length - 1] as SlotName
  const parent = rowAt(doc, parentPath)
  const node = parent.children[nodeIndex]
  if (!node || node.kind === 'text') return state
  const currentRow = slotOf(node, slot)

  // 当前槽非空：只把光标移到结构左边，不拆（再按一次 Backspace 才进入/删除）
  if (currentRow.children.length > 0) {
    return { ...state, cursor: { path: parentPath, index: nodeIndex } }
  }

  // 当前槽为空 → 拆结构，保留另一槽
  if (node.kind === 'fraction') {
    const other = slot === 'numerator' ? node.denominator : node.numerator
    return dismantle(state, parentPath, nodeIndex, [other.children])
  }
  if (node.kind === 'power') {
    // 指数为空：删指数，底数保留在外层
    const other = slot === 'exponent' ? node.base : node.exponent
    return dismantle(state, parentPath, nodeIndex, [other.children])
  }
  return dismantle(state, parentPath, nodeIndex, [node.children.children])
}

/** 在槽的末尾按 Delete：对称处理 */
function exitSlotForward(state: EditorState): EditorState {
  const { doc, cursor } = state
  const parentPath = cursor.path.slice(0, -2)
  const nodeIndex = cursor.path[cursor.path.length - 2] as number
  const slot = cursor.path[cursor.path.length - 1] as SlotName
  const parent = rowAt(doc, parentPath)
  const node = parent.children[nodeIndex]
  if (!node || node.kind === 'text') return state
  const currentRow = slotOf(node, slot)

  if (currentRow.children.length > 0) {
    return { ...state, cursor: { path: parentPath, index: nodeIndex + 1 } }
  }
  if (node.kind === 'fraction') {
    const other = slot === 'numerator' ? node.denominator : node.numerator
    return dismantle(state, parentPath, nodeIndex, [other.children])
  }
  if (node.kind === 'power') {
    const other = slot === 'exponent' ? node.base : node.exponent
    return dismantle(state, parentPath, nodeIndex, [other.children])
  }
  return dismantle(state, parentPath, nodeIndex, [node.children.children])
}

// ---------- 方向键 ----------

/** 光标左移：在槽开头时回到外层结构左侧，不跨过相邻符号 */
export function moveLeft(state: EditorState, extend = false): EditorState {
  const { doc, cursor, selection } = state
  if (extend) return extendSelectionTo(state, -1)
  if (selection) {
    const { start } = normalizeSelection(selection)
    return { ...state, cursor: start, selection: null }
  }
  const r = rowAt(doc, cursor.path)
  if (cursor.index > 0) {
    const left = r.children[cursor.index - 1]
    if (left.kind === 'text') {
      // 字符块内部逐字移动
      return { ...state, cursor: { path: cursor.path, index: cursor.index - 1 } }
    }
    // 结构：进它最后一个槽的末尾
    const slot = lastSlot(left)!
    const slotR = slotOf(left, slot as SlotName)
    return { ...state, cursor: { path: [...cursor.path, cursor.index - 1, slot], index: slotR.children.length } }
  }
  if (cursor.path.length > 0) {
    // 槽开头：先尝试移到同一结构的兄弟槽，再退外层
    const parentPath = cursor.path.slice(0, -2)
    const nodeIndex = cursor.path[cursor.path.length - 2] as number
    const slot = cursor.path[cursor.path.length - 1] as SlotName
    const parent = rowAt(doc, parentPath)
    const node = parent.children[nodeIndex]
    if (node.kind === 'power' && slot === 'exponent') {
      return { ...state, cursor: { path: [...parentPath, nodeIndex, 'base'], index: node.base.children.length } }
    }
    if (node.kind === 'fraction' && slot === 'denominator') {
      return { ...state, cursor: { path: [...parentPath, nodeIndex, 'numerator'], index: node.numerator.children.length } }
    }
    // 分子/底数开头 → 外层结构左边
    return { ...state, cursor: { path: parentPath, index: nodeIndex } }
  }
  return state
}

export function moveRight(state: EditorState, extend = false): EditorState {
  const { doc, cursor, selection } = state
  if (extend) return extendSelectionTo(state, 1)
  if (selection) {
    const { end } = normalizeSelection(selection)
    return { ...state, cursor: end, selection: null }
  }
  const r = rowAt(doc, cursor.path)
  if (cursor.index < r.children.length) {
    const right = r.children[cursor.index]
    if (right.kind === 'text') {
      return { ...state, cursor: { path: cursor.path, index: cursor.index + 1 } }
    }
    const slot = firstSlot(right)!
    return { ...state, cursor: { path: [...cursor.path, cursor.index, slot], index: 0 } }
  }
  if (cursor.path.length > 0) {
    // 槽末尾：先尝试移到同一结构的兄弟槽，再退外层
    const parentPath = cursor.path.slice(0, -2)
    const nodeIndex = cursor.path[cursor.path.length - 2] as number
    const slot = cursor.path[cursor.path.length - 1] as SlotName
    const parent = rowAt(doc, parentPath)
    const node = parent.children[nodeIndex]
    if (node.kind === 'power' && slot === 'base') {
      return { ...state, cursor: { path: [...parentPath, nodeIndex, 'exponent'], index: 0 } }
    }
    if (node.kind === 'fraction' && slot === 'numerator') {
      return { ...state, cursor: { path: [...parentPath, nodeIndex, 'denominator'], index: 0 } }
    }
    // 指数/分母末尾 → 外层结构右边
    return { ...state, cursor: { path: parentPath, index: nodeIndex + 1 } }
  }
  return state
}

/** 上移：分母开头 → 分子开头；指数 → 底数；否则尝试外层 */
export function moveUp(state: EditorState): EditorState {
  const { doc, cursor } = state
  if (cursor.path.length < 2) return state
  const parentPath = cursor.path.slice(0, -2)
  const nodeIndex = cursor.path[cursor.path.length - 2] as number
  const slot = cursor.path[cursor.path.length - 1] as SlotName
  const parent = rowAt(doc, parentPath)
  const node = parent.children[nodeIndex]
  if (node.kind === 'fraction' && slot === 'denominator') {
    return { ...state, cursor: { path: [...parentPath, nodeIndex, 'numerator'], index: Math.min(cursor.index, node.numerator.children.length) } }
  }
  if (node.kind === 'power' && slot === 'exponent') {
    return { ...state, cursor: { path: [...parentPath, nodeIndex, 'base'], index: Math.min(cursor.index, node.base.children.length) } }
  }
  // 其它槽：回到外层结构左侧
  return { ...state, cursor: { path: parentPath, index: nodeIndex } }
}

/** 下移：分子 → 分母；底数 → 指数 */
export function moveDown(state: EditorState): EditorState {
  const { doc, cursor } = state
  if (cursor.path.length < 2) return state
  const parentPath = cursor.path.slice(0, -2)
  const nodeIndex = cursor.path[cursor.path.length - 2] as number
  const slot = cursor.path[cursor.path.length - 1] as SlotName
  const parent = rowAt(doc, parentPath)
  const node = parent.children[nodeIndex]
  if (node.kind === 'fraction' && slot === 'numerator') {
    return { ...state, cursor: { path: [...parentPath, nodeIndex, 'denominator'], index: Math.min(cursor.index, node.denominator.children.length) } }
  }
  if (node.kind === 'power' && slot === 'base') {
    return { ...state, cursor: { path: [...parentPath, nodeIndex, 'exponent'], index: Math.min(cursor.index, node.exponent.children.length) } }
  }
  return { ...state, cursor: { path: parentPath, index: nodeIndex + 1 } }
}

export function moveHome(state: EditorState): EditorState {
  return { ...state, cursor: { path: state.cursor.path, index: 0 }, selection: null }
}

export function moveEnd(state: EditorState): EditorState {
  const r = rowAt(state.doc, state.cursor.path)
  return { ...state, cursor: { path: state.cursor.path, index: r.children.length }, selection: null }
}

// ---------- 选区 ----------

function extendSelectionTo(state: EditorState, dir: -1 | 1): EditorState {
  const anchor = state.selection ? state.selection.anchor : state.cursor
  const moved = dir === -1 ? moveLeft({ ...state, selection: null }) : moveRight({ ...state, selection: null })
  const focus = moved.cursor
  if (compareCursor(anchor, focus) === 0) {
    return { ...state, cursor: anchor, selection: null }
  }
  if (!sameRow(anchor, focus)) {
    // 选区只允许同一 row；走到结构边缘就夹住
    return state
  }
  return { ...state, cursor: focus, selection: { anchor, focus } }
}

/** 双击：选中光标附近的整个字符块；在结构上则选中该结构 */
export function selectWordAt(state: EditorState, cursor: Cursor): EditorState {
  const r = rowAt(state.doc, cursor.path)
  if (r.children.length === 0) return { ...state, cursor, selection: null }
  const index = Math.min(cursor.index, r.children.length - 1)
  const anchor: Cursor = { path: cursor.path, index }
  const focus: Cursor = { path: cursor.path, index: index + 1 }
  return { ...state, cursor: focus, selection: { anchor, focus } }
}

/** 给视图层点击定位用：判断某 row 的 index 是否为空槽 */
export function isEmptyAt(doc: RowNode, path: PathStep[]): boolean {
  return isEmptyRow(rowAt(doc, path))
}

/** 快照：撤销栈保存深拷贝，粘贴/撤销不会互相引用 */
export function snapshot(s: EditorState): EditorState {
  return {
    doc: cloneDoc(s.doc),
    cursor: JSON.parse(JSON.stringify(s.cursor)) as Cursor,
    selection: s.selection ? (JSON.parse(JSON.stringify(s.selection)) as Selection) : null,
  }
}

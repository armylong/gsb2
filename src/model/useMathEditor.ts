// 单个编辑器实例的状态中心：文档 + 光标 + 历史 + 粘贴/导出
import { computed, ref } from 'vue'
import {
  Cursor,
  PathStep,
  RowNode,
  Selection,
  cloneDoc,
  emptyDoc,
  findEmptySlot,
  rowAt,
} from './mathModel'
import {
  EditorState,
  StructureKind,
  backspace,
  forwardDelete,
  insertNodes,
  insertStructure,
  insertText,
  isInputChar,
  moveDown,
  moveEnd,
  moveHome,
  moveLeft,
  moveRight,
  moveUp,
  selectWordAt,
  snapshot,
  wrapSelection,
} from './commands'
import { History, canRedo, canUndo, commit, createHistory, redo, undo } from './history'
import { ParseError, parseText, serialize } from './textCodec'

export interface PasteError {
  message: string
  position: number
  length: number
  source: string
}

export function useMathEditor(initial?: RowNode) {
  const startState: EditorState = {
    doc: initial ? cloneDoc(initial) : emptyDoc(),
    cursor: { path: [], index: initial ? initial.children.length : 0 },
    selection: null,
  }
  const history: History = createHistory(startState)
  const pasteError = ref<PasteError | null>(null)

  const state = computed<EditorState>(() => history.present)
  const doc = computed(() => state.value.doc)
  const cursor = computed(() => state.value.cursor)
  const selection = computed(() => state.value.selection)
  const isComplete = computed(() => findEmptySlot(doc.value) === null)
  const undoable = computed(() => canUndo(history))
  const redoable = computed(() => canRedo(history))

  function apply(fn: (s: EditorState) => EditorState, tag: string) {
    const next = fn(snapshot(history.present))
    if (next === history.present) return
    commit(history, next, tag)
    pasteError.value = null
  }

  function typeChar(ch: string) {
    if (!isInputChar(ch) && ch !== '×') return
    apply((s) => insertText(s, ch), 'type')
  }

  function insert(kind: StructureKind) {
    apply((s) => insertStructure(s, kind), 'structure')
  }

  function wrap(kind: StructureKind) {
    apply((s) => wrapSelection(s, kind), 'wrap')
  }

  function del() {
    apply((s) => backspace(s), 'delete')
  }

  function delForward() {
    apply((s) => forwardDelete(s), 'delete')
  }

  function left(extend = false) {
    apply((s) => moveLeft(s, extend), 'move')
  }
  function right(extend = false) {
    apply((s) => moveRight(s, extend), 'move')
  }
  function up() {
    apply((s) => moveUp(s), 'move')
  }
  function down() {
    apply((s) => moveDown(s), 'move')
  }
  function home() {
    apply((s) => moveHome(s), 'move')
  }
  function end() {
    apply((s) => moveEnd(s), 'move')
  }

  function undoEdit() {
    undo(history)
  }
  function redoEdit() {
    redo(history)
  }

  function setCursor(c: Cursor, sel: Selection | null = null) {
    // 点击定位不进撤销栈，但仍走 present 替换以便视图更新
    history.present = { ...snapshot(history.present), cursor: c, selection: sel }
    history.lastTag = null
  }

  function doubleClickAt(c: Cursor) {
    const next = selectWordAt(snapshot(history.present), c)
    history.present = next
    history.lastTag = null
  }

  function dragSelect(anchor: Cursor, focus: Cursor) {
    if (anchor.path.length !== focus.path.length) return
    if (!anchor.path.every((v, i) => v === focus.path[i])) return
    if (anchor.index === focus.index) {
      setCursor(focus, null)
      return
    }
    history.present = { ...snapshot(history.present), cursor: focus, selection: { anchor, focus } }
    history.lastTag = null
  }

  /** 导出纯文本 */
  function exportText(): string {
    return serialize(doc.value)
  }

  /**
   * 粘贴纯文本。解析失败保留原式，错误带位置；成功后作为一组节点插入，
   * 整体进一次撤销栈。
   */
  function pasteText(raw: string): boolean {
    pasteError.value = null
    let parsed: RowNode
    try {
      parsed = parseText(raw)
    } catch (e) {
      const err = e as ParseError
      pasteError.value = { ...err, source: raw }
      return false
    }
    const nodes = parsed.children
    apply((s) => insertNodes(s, nodes), 'paste')
    return true
  }

  function clearPasteError() {
    pasteError.value = null
  }

  function rowAtPath(path: PathStep[]): RowNode {
    return rowAt(doc.value, path)
  }

  return {
    // 状态
    state,
    doc,
    cursor,
    selection,
    history,
    pasteError,
    isComplete,
    undoable,
    redoable,
    // 编辑动作
    typeChar,
    insert,
    wrap,
    del,
    delForward,
    left,
    right,
    up,
    down,
    home,
    end,
    undoEdit,
    redoEdit,
    setCursor,
    doubleClickAt,
    dragSelect,
    exportText,
    pasteText,
    clearPasteError,
    rowAtPath,
  }
}

export type MathEditor = ReturnType<typeof useMathEditor>

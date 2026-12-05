import { reactive } from 'vue'
import type { BlockedReason, DocState, DropTarget } from '../types'
import { cloneDoc, describeTarget, evaluateMove, findNode } from '../engine/tree'
import { activeDoc, commitMove, expandChapter, store } from '../store/doc'
import { focusRow } from '../utils/focus'

/** 行的命中信息：chapter 行有三种落点区，page 行只有前 / 后缝隙 */
export interface RowHitInfo {
  kind: 'chapter' | 'page'
  nodeId: string
  parentId: string
}

export interface DropIndicator {
  target: DropTarget
  valid: boolean
  reason: BlockedReason | null
  label: string
  key: string
}

interface DndState {
  active: boolean
  ids: string[]
  anchorId: string
  /** 拖拽开始瞬间的完整文档快照，作为本次调整组的 before */
  before: DocState | null
  indicator: DropIndicator | null
  hoverTimer: ReturnType<typeof setTimeout> | null
  dragOverRowId: string | null
}

export const dnd = reactive<DndState>({
  active: false,
  ids: [],
  anchorId: '',
  before: null,
  indicator: null,
  hoverTimer: null,
  dragOverRowId: null,
})

function clearHoverTimer(): void {
  if (dnd.hoverTimer) {
    clearTimeout(dnd.hoverTimer)
    dnd.hoverTimer = null
  }
}

function indicatorKey(t: DropTarget): string {
  if (t.type === 'gap') return `gap:${t.parentId}:${t.anchorId}:${t.where}`
  return `into:${t.chapterId}:${t.where}`
}

/** 根据指针在行内的相对位置计算落点 */
export function resolveTargetAt(clientY: number, el: HTMLElement, row: RowHitInfo): DropTarget {
  const rect = el.getBoundingClientRect()
  const ratio = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5

  if (row.kind === 'chapter') {
    // 章行：上下边缘是「插到章前 / 章后（两章之间）」，中部是「放进章里」
    if (ratio < 0.28) {
      return { type: 'gap', parentId: row.parentId, anchorId: row.nodeId, where: 'before' }
    }
    if (ratio > 0.72) {
      return { type: 'gap', parentId: row.parentId, anchorId: row.nodeId, where: 'after' }
    }
    return { type: 'into', chapterId: row.nodeId, where: ratio < 0.5 ? 'start' : 'end' }
  }

  // 页行：上半 = 插到该页之前，下半 = 插到该页之后
  return { type: 'gap', parentId: row.parentId, anchorId: row.nodeId, where: ratio < 0.5 ? 'before' : 'after' }
}

export function beginDrag(anchorId: string): void {
  const doc = activeDoc()
  const ids = doc.selection.includes(anchorId) && doc.selection.length > 0 ? [...doc.selection] : [anchorId]
  dnd.active = true
  dnd.ids = ids
  dnd.anchorId = anchorId
  dnd.before = cloneDoc(activeDoc())
  dnd.indicator = null
  dnd.dragOverRowId = null
  document.body.classList.add('toc-dragging')
}

/** dragover：实时计算落点并预检规则，更新可分辨的落点指示 */
export function updateHover(e: DragEvent, el: HTMLElement, row: RowHitInfo): void {
  if (!dnd.active) return
  const target = resolveTargetAt(e.clientY, el, row)
  const doc = activeDoc()
  const evaluation = evaluateMove(doc, dnd.ids, target)

  const indicator: DropIndicator = {
    target,
    valid: evaluation.ok,
    reason: evaluation.ok ? null : evaluation.reason,
    label: describeTarget(doc.tree, target),
    key: indicatorKey(target),
  }
  dnd.indicator = indicator
  dnd.dragOverRowId = row.nodeId
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'

  // 悬停在折叠章的「放入」区：停留片刻自动展开，方便对准内部位置
  if (target.type === 'into') {
    const chapter = findNode(doc.tree, target.chapterId)
    const isOpen = chapter ? doc.expanded.includes(chapter.node.id) : false
    if (!isOpen) {
      clearHoverTimer()
      dnd.hoverTimer = setTimeout(() => {
        expandChapter(target.chapterId)
      }, 650)
    } else {
      clearHoverTimer()
    }
  } else {
    clearHoverTimer()
  }
}

export function endDrag(): void {
  clearHoverTimer()
  dnd.active = false
  dnd.ids = []
  dnd.anchorId = ''
  dnd.before = null
  dnd.indicator = null
  dnd.dragOverRowId = null
  document.body.classList.remove('toc-dragging')
}

/** drop：以最后一次悬停计算的落点为准提交（提交时会再权威校验一次） */
export function handleDrop(e: DragEvent, el: HTMLElement, row: RowHitInfo): void {
  e.preventDefault()
  e.stopPropagation()
  if (!dnd.active) return

  const target = resolveTargetAt(e.clientY, el, row)
  const ids = [...dnd.ids]
  const before = dnd.before
  const anchorId = dnd.anchorId
  endDrag()

  const result = commitMove({ movedIds: ids, target, before })
  if (result === 'committed') {
    store.docs[store.activeManualId].focusedId = anchorId
    focusRow(anchorId)
  }
}

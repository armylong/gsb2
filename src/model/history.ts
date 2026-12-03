// 撤销/重做：每次「提交一个编辑动作」压一条快照；连续字符输入合并为一条
import { reactive, readonly } from 'vue'
import { EditorState, snapshot } from './commands'

export interface History {
  past: EditorState[]
  present: EditorState
  future: EditorState[]
  /** 用于合并连续输入：上一条动作的类型标记 */
  lastTag: string | null
}

const MAX_HISTORY = 200

export function createHistory(initial: EditorState) {
  return reactive<History>({
    past: [],
    present: snapshot(initial),
    future: [],
    lastTag: null,
  })
}

/**
 * 提交新状态。
 * tag 相同且属于可合并类型（连续打字/连续删字）时，只移动 present，
 * 保留第一条动作前的快照作为撤销点。
 */
export function commit(history: History, next: EditorState, tag: string): void {
  const mergeable = tag === 'type' || tag === 'delete'
  if (mergeable && history.lastTag === tag && history.past.length > 0) {
    history.present = snapshot(next)
    history.future = []
    return
  }
  history.past.push(snapshot(history.present))
  if (history.past.length > MAX_HISTORY) history.past.shift()
  history.present = snapshot(next)
  history.future = []
  history.lastTag = tag
}

export function undo(history: History): boolean {
  const prev = history.past.pop()
  if (!prev) return false
  history.future.push(snapshot(history.present))
  history.present = prev
  history.lastTag = null
  return true
}

export function redo(history: History): boolean {
  const next = history.future.pop()
  if (!next) return false
  history.past.push(snapshot(history.present))
  history.present = next
  history.lastTag = null
  return true
}

export function canUndo(history: History): boolean {
  return history.past.length > 0
}

export function canRedo(history: History): boolean {
  return history.future.length > 0
}

/** 只读视图，避免组件直接改历史 */
export function readonlyHistory(history: History) {
  return readonly(history)
}

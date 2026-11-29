/**
 * 全局状态：板状态 + 可回退历史（每一步留存当时的面积式）+ 多个学生练习位。
 * 练习位整体持久化到 localStorage，切换学生时当前图自动保存。
 */
import { computed, reactive, watch } from 'vue'
import type { BoardState } from './board.ts'
import { initialState, buildExpression } from './board.ts'
import type { Frac } from './frac.ts'

export interface HistoryEntry {
  state: BoardState
  action: string
  expression: string[]
  time: number
}

export interface Slot {
  id: string
  name: string
  board: BoardState
  history: HistoryEntry[]
  index: number
  answersHidden: boolean
}

const STORAGE_KEY = 'fraction-area-board-v1'
const HISTORY_CAP = 80

let slotSeq = 0
function newSlotId(): string {
  slotSeq += 1
  return `slot-${Date.now().toString(36)}-${slotSeq}`
}

function entry(state: BoardState, action: string): HistoryEntry {
  return { state, action, expression: buildExpression(state).lines, time: Date.now() }
}

function makeSlot(name: string, board: BoardState, hidden: boolean): Slot {
  return {
    id: newSlotId(),
    name,
    board,
    history: [entry(board, '初始板面')],
    index: 0,
    answersHidden: hidden,
  }
}

interface PersistShape {
  slots: Slot[]
  currentId: string
}

function load(): { slots: Slot[]; currentId: string } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) throw new Error('no data')
    const data = JSON.parse(raw) as PersistShape
    if (!Array.isArray(data.slots) || data.slots.length === 0) throw new Error('bad data')
    return { slots: data.slots, currentId: data.currentId }
  } catch {
    const first = makeSlot('演示板', initialState(), false)
    return { slots: [first], currentId: first.id }
  }
}

const loaded = load()
export const store = reactive({
  slots: loaded.slots as Slot[],
  currentId: loaded.currentId as string,
})

export const currentSlot = computed<Slot>(() => {
  const found = store.slots.find(s => s.id === store.currentId)
  return found ?? store.slots[0]
})

export const currentBoard = computed<BoardState>(() => {
  const slot = currentSlot.value
  return slot.history[slot.index].state
})

export const canUndo = computed(() => currentSlot.value.index > 0)
export const canRedo = computed(() => currentSlot.value.index < currentSlot.value.history.length - 1)

/** 应用一个板面变更，截断 redo 并写入历史 */
export function apply(mutator: (s: BoardState) => BoardState, action: string): void {
  const slot = currentSlot.value
  const base = slot.history[slot.index].state
  const next = mutator(base)
  slot.history = slot.history.slice(0, slot.index + 1)
  slot.history.push(entry(next, action))
  if (slot.history.length > HISTORY_CAP) slot.history.shift()
  slot.index = slot.history.length - 1
  slot.board = next
}

export function undo(): void {
  const slot = currentSlot.value
  if (slot.index > 0) {
    slot.index -= 1
    slot.board = slot.history[slot.index].state
  }
}

export function redo(): void {
  const slot = currentSlot.value
  if (slot.index < slot.history.length - 1) {
    slot.index += 1
    slot.board = slot.history[slot.index].state
  }
}

/** 跳到历史中的某一步（保留后面的步骤，仍可 redo 回去） */
export function jumpTo(i: number): void {
  const slot = currentSlot.value
  if (i >= 0 && i < slot.history.length) {
    slot.index = i
    slot.board = slot.history[i].state
  }
}

export function setAnswersHidden(hidden: boolean): void {
  currentSlot.value.answersHidden = hidden
}

export function addSlot(): string {
  const slot = makeSlot(`学生练习 ${store.slots.length + 1}`, initialState(), true)
  store.slots.push(slot)
  store.currentId = slot.id
  return slot.id
}

export function switchSlot(id: string): void {
  if (store.slots.some(s => s.id === id)) store.currentId = id
}

export function renameSlot(id: string, name: string): void {
  const slot = store.slots.find(s => s.id === id)
  if (slot && name.trim()) slot.name = name.trim()
}

export function deleteSlot(id: string): void {
  if (store.slots.length <= 1) return
  const i = store.slots.findIndex(s => s.id === id)
  if (i < 0) return
  store.slots.splice(i, 1)
  if (store.currentId === id) store.currentId = store.slots[Math.max(0, i - 1)].id
}

/** 用一组（状态, 动作）覆盖当前练习位的历史，用于载入教学范例 */
export function loadScenario(steps: Array<{ state: BoardState; action: string }>, slotName: string): void {
  let slot = currentSlot.value
  if (slot.name === '演示板' && slot.history.length <= 1) {
    slot.name = slotName
  }
  slot.history = steps.map((s, i) => entry(s.state, i === 0 ? `范例起点：${s.action}` : s.action))
  slot.index = slot.history.length - 1
  slot.board = slot.history[slot.index].state
  slot.answersHidden = false
}

export function resetBoard(): void {
  const slot = currentSlot.value
  const fresh = initialState()
  slot.history = [entry(fresh, '重置板面')]
  slot.index = 0
  slot.board = fresh
}

// 持久化
watch(
  () => JSON.stringify({ slots: store.slots, currentId: store.currentId }),
  (raw) => {
    try { localStorage.setItem(STORAGE_KEY, raw) } catch { /* 存储满时静默 */ }
  },
)

export type { Frac }

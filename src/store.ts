import { computed, reactive } from 'vue'
import { computeTimeline, previewCorrection } from './engine/engine'
import type { CorrectionPreview } from './engine/engine'
import type { Drill } from './engine/drills'
import type { GameSetup, MatchConfig, MatchEvent, TeamId } from './engine/types'

interface AppState {
  started: boolean
  config: MatchConfig | null
  events: MatchEvent[]
  /** 更正快照栈：每次更正前压入，撤回时弹出恢复 */
  undoStack: MatchEvent[][]
  /** 回看游标：null = 最新；否则为已应用的事件条数 */
  viewIndex: number | null
  note: string
}

export const state = reactive<AppState>({
  started: false,
  config: null,
  events: [],
  undoStack: [],
  viewIndex: null,
  note: '',
})

let counter = 0
export const nextId = () => `ev-${Date.now().toString(36)}-${++counter}`

export const timeline = computed(() => computeTimeline(state.events))

/** 当前展示的画面（回看时为历史某一帧） */
export const viewFrame = computed(() => {
  const tl = timeline.value
  if (state.viewIndex === null || state.viewIndex >= tl.entries.length) return tl.final
  if (state.viewIndex <= 0) return null
  return tl.entries[state.viewIndex - 1].stateAfter
})

export const isLive = computed(() => state.viewIndex === null)

export function startMatch(config: MatchConfig, firstGame: GameSetup) {
  state.config = config
  state.events = [{ kind: 'game-start', id: nextId(), setup: firstGame }]
  state.undoStack = []
  state.viewIndex = null
  state.started = true
}

export function recordRally(winner: TeamId) {
  const frame = timeline.value.final
  if (!frame || frame.gameOver || frame.matchOver) return
  state.events.push({ kind: 'rally', id: nextId(), winner, note: state.note.trim() })
  state.note = ''
  state.viewIndex = null
}

export function startNextGame(setup: GameSetup) {
  const frame = timeline.value.final
  if (!frame || !frame.gameOver || frame.matchOver) return
  state.events.push({ kind: 'game-start', id: nextId(), setup })
  state.viewIndex = null
}

/** 更正某条回合记录（先由调用方用 makePreview 预览确认） */
export function makePreview(eventId: string, patch: { winner?: TeamId; note?: string }): CorrectionPreview | null {
  const idx = state.events.findIndex((e) => e.id === eventId)
  if (idx < 0) return null
  const next = state.events.map((e) =>
    e.id === eventId && e.kind === 'rally'
      ? { ...e, winner: patch.winner ?? e.winner, note: patch.note ?? e.note }
      : e,
  )
  return previewCorrection(state.events, next)
}

export function commitCorrection(eventId: string, patch: { winner?: TeamId; note?: string }) {
  const snapshot = state.events.map((e) => ({ ...e }))
  state.undoStack.push(snapshot)
  state.events = state.events.map((e) =>
    e.id === eventId && e.kind === 'rally'
      ? { ...e, winner: patch.winner ?? e.winner, note: patch.note ?? e.note }
      : e,
  )
  state.viewIndex = null
}

/** 撤回上一次更正：站位、分数、当前局随事件序列一起恢复 */
export function undoCorrection() {
  const prev = state.undoStack.pop()
  if (prev) {
    state.events = prev
    state.viewIndex = null
  }
}

/** 丢弃一条待人工重放的记录 */
export function discardPending(eventId: string) {
  state.events = state.events.filter((e) => e.id !== eventId)
}

export function loadDrill(drill: Drill) {
  state.config = drill.config
  state.events = drill.events.map((e) => ({ ...e }))
  state.undoStack = []
  state.viewIndex = 0 // 从初始状态开始逐回合回看
  state.started = true
}

export function resetAll() {
  state.started = false
  state.config = null
  state.events = []
  state.undoStack = []
  state.viewIndex = null
  state.note = ''
}

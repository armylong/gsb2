import type {
  CourtSide,
  Frame,
  GameSetup,
  MatchEvent,
  PlayerRole,
  TeamId,
  Timeline,
  TimelineEntry,
} from './types'

// —— 本练习的缩短赛制 ——
export const GAME_POINT = 7 // 每局先到 7 分结束
export const DECIDING_FLIP_POINT = 4 // 决胜局任一方先到 4 分换场
export const GAMES_TO_WIN = 2 // 三局两胜
export const MAX_GAMES = 3

export const other = (t: TeamId): TeamId => (t === 'A' ? 'B' : 'A')

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/** 发球方按本方分数奇偶选区：偶右奇左 */
export function servingCourt(score: number): CourtSide {
  return score % 2 === 0 ? 'right' : 'left'
}

export function serverOf(frame: Frame): PlayerRole {
  const court = servingCourt(frame.score[frame.servingTeam])
  return { team: frame.servingTeam, playerId: frame.courts[frame.servingTeam][court], court }
}

/** 接球人是对方斜对角，即同一奇偶侧发球区里的队员 */
export function receiverOf(frame: Frame): PlayerRole {
  const recv = other(frame.servingTeam)
  const court = servingCourt(frame.score[frame.servingTeam])
  return { team: recv, playerId: frame.courts[recv][court], court }
}

function newGameFrame(setup: GameSetup, prev: Frame | null): Frame {
  const gameIndex = prev === null ? 0 : prev.gameIndex + 1
  const maxScore = Math.max(setup.initialScore.A, setup.initialScore.B)
  return {
    gameIndex,
    score: { ...setup.initialScore },
    servingTeam: setup.servingTeam,
    courts: clone(setup.courts),
    // 局间换场：只翻转场地方向；首局不翻
    endsFlipped: prev === null ? false : !prev.endsFlipped,
    // 决胜局若初始分已过换场点，视为换场已发生
    flipDone: gameIndex === MAX_GAMES - 1 ? maxScore >= DECIDING_FLIP_POINT : false,
    gameOver: false,
    gameWinner: null,
    gamesWon: prev ? { ...prev.gamesWon } : { A: 0, B: 0 },
    matchOver: false,
    matchWinner: null,
  }
}

/**
 * 事件溯源：从事件序列重放整条时间线。
 * 任何放不进当前局的事件（局/场已结束）都进 pending，保留待人工重放。
 */
export function computeTimeline(events: MatchEvent[]): Timeline {
  const entries: TimelineEntry[] = []
  const pending: MatchEvent[] = []
  let frame: Frame | null = null

  events.forEach((event, index) => {
    if (event.kind === 'game-start') {
      const canStart = frame === null || (frame.gameOver && !frame.matchOver)
      if (!canStart) {
        pending.push(event)
        return
      }
      frame = newGameFrame(event.setup, frame)
      entries.push({ event, index, stateAfter: clone(frame) })
      return
    }

    // rally
    if (!frame || frame.gameOver || frame.matchOver) {
      pending.push(event)
      return
    }
    const stateBefore = clone(frame)
    const server = serverOf(frame)
    const receiver = receiverOf(frame)

    frame.score[event.winner] += 1
    let swapped = false
    if (event.winner === frame.servingTeam) {
      // 发球方得分：本队左右互换，同一人换区继续发
      const c = frame.courts[event.winner]
      frame.courts[event.winner] = { left: c.right, right: c.left }
      swapped = true
    } else {
      // 接球方得分：换发，双方站位不动
      frame.servingTeam = event.winner
    }

    // 决胜局中途换场：任一方先到 4 分，只调场地方向
    let flipped = false
    if (
      frame.gameIndex === MAX_GAMES - 1 &&
      !frame.flipDone &&
      Math.max(frame.score.A, frame.score.B) >= DECIDING_FLIP_POINT
    ) {
      frame.endsFlipped = !frame.endsFlipped
      frame.flipDone = true
      flipped = true
    }

    // 局 / 场结束判定
    let gameEnded: TeamId | null = null
    let matchEnded: TeamId | null = null
    if (frame.score[event.winner] >= GAME_POINT) {
      frame.gameOver = true
      frame.gameWinner = event.winner
      frame.gamesWon[event.winner] += 1
      gameEnded = event.winner
      if (frame.gamesWon[event.winner] >= GAMES_TO_WIN || frame.gameIndex === MAX_GAMES - 1) {
        frame.matchOver = true
        frame.matchWinner = event.winner
        matchEnded = event.winner
      }
    }

    entries.push({
      event,
      index,
      stateBefore,
      stateAfter: clone(frame),
      server,
      receiver,
      swapped,
      flipped,
      gameEnded,
      matchEnded,
    })
  })

  return { entries, pending, final: frame ? clone(frame) : null }
}

// —— 更正预览：对比更正前后每条记录的发球人 / 接球人 / 局边界 ——

export interface EntryDiff {
  eventId: string
  kind: 'rally' | 'game-start'
  /** 旧时间线里的位置；若更正后该记录进不了原局（进 pending）则为 null */
  before: { gameIndex: number; server: PlayerRole | null; receiver: PlayerRole | null; score: string } | null
  after: { gameIndex: number; server: PlayerRole | null; receiver: PlayerRole | null; score: string } | null
}

export interface CorrectionPreview {
  diffs: EntryDiff[]
  /** 更正后新进入 pending 的事件 */
  newlyPending: string[]
  /** 更正后从 pending 回到时间线的事件 */
  restored: string[]
}

const snapOf = (e: TimelineEntry) => ({
  gameIndex: e.stateAfter.gameIndex,
  server: e.server ?? null,
  receiver: e.receiver ?? null,
  score: e.stateBefore
    ? `${e.stateBefore.score.A}-${e.stateBefore.score.B}`
    : `开局 ${e.stateAfter.score.A}-${e.stateAfter.score.B}`,
})

export function previewCorrection(events: MatchEvent[], nextEvents: MatchEvent[]): CorrectionPreview {
  const before = computeTimeline(events)
  const after = computeTimeline(nextEvents)
  const beforeById = new Map(before.entries.map((e) => [e.event.id, e]))
  const afterById = new Map(after.entries.map((e) => [e.event.id, e]))

  const ids: string[] = []
  for (const e of before.entries) if (!ids.includes(e.event.id)) ids.push(e.event.id)
  for (const e of after.entries) if (!ids.includes(e.event.id)) ids.push(e.event.id)

  const diffs: EntryDiff[] = []
  for (const id of ids) {
    const b = beforeById.get(id)
    const a = afterById.get(id)
    const bSnap = b ? snapOf(b) : null
    const aSnap = a ? snapOf(a) : null
    const changed =
      JSON.stringify(bSnap) !== JSON.stringify(aSnap) ||
      (b === null) !== (a === null)
    if (changed) {
      diffs.push({
        eventId: id,
        kind: (b ?? a)!.event.kind,
        before: bSnap,
        after: aSnap,
      })
    }
  }

  const beforePending = new Set(before.pending.map((e) => e.id))
  const afterPending = new Set(after.pending.map((e) => e.id))
  return {
    diffs,
    newlyPending: [...afterPending].filter((id) => !beforePending.has(id)),
    restored: [...beforePending].filter((id) => !afterPending.has(id)),
  }
}

// —— 核对表 ——

export interface ChecklistRow {
  no: number
  game: number
  scoreBefore: string
  servingTeam: TeamId
  serverId: string
  serverCourt: CourtSide
  receiverId: string
  receiverCourt: CourtSide
  winner: TeamId
  swapped: boolean
  flipped: boolean
  gameEnded: boolean
  note: string
}

export function buildChecklist(timeline: Timeline): ChecklistRow[] {
  const rows: ChecklistRow[] = []
  let no = 0
  for (const e of timeline.entries) {
    if (e.event.kind !== 'rally' || !e.server || !e.receiver || !e.stateBefore) continue
    no += 1
    rows.push({
      no,
      game: e.stateAfter.gameIndex + 1,
      scoreBefore: `${e.stateBefore.score.A}-${e.stateBefore.score.B}`,
      servingTeam: e.server.team,
      serverId: e.server.playerId,
      serverCourt: e.server.court,
      receiverId: e.receiver.playerId,
      receiverCourt: e.receiver.court,
      winner: e.event.winner,
      swapped: !!e.swapped,
      flipped: !!e.flipped,
      gameEnded: !!e.gameEnded,
      note: e.event.note,
    })
  }
  return rows
}

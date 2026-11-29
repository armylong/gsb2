// 羽毛球双打发球站位 —— 领域类型
export type TeamId = 'A' | 'B'
export type CourtSide = 'left' | 'right'

export interface Player {
  id: string
  name: string
}

/** 某队某一时刻的左右站位（从本队面对球网视角的左/右发球区） */
export interface CourtPositions {
  left: string // playerId
  right: string // playerId
}

/** 一局的开局设置（首局由初始设置来，后续局由局间设置来） */
export interface GameSetup {
  servingTeam: TeamId
  courts: Record<TeamId, CourtPositions>
  initialScore: Record<TeamId, number>
}

export interface MatchConfig {
  teamNames: Record<TeamId, string>
  players: Record<TeamId, [Player, Player]>
}

export type MatchEvent =
  | { kind: 'game-start'; id: string; setup: GameSetup }
  | { kind: 'rally'; id: string; winner: TeamId; note: string }

/** 某一时刻的完整场面状态（不可变快照） */
export interface Frame {
  gameIndex: number // 0 起
  score: Record<TeamId, number>
  servingTeam: TeamId
  courts: Record<TeamId, CourtPositions>
  endsFlipped: boolean // 场地方向是否相对开局翻转（换场只调方向，不动左右站位）
  flipDone: boolean // 决胜局到 4 分的中途换场是否已发生
  gameOver: boolean
  gameWinner: TeamId | null
  gamesWon: Record<TeamId, number>
  matchOver: boolean
  matchWinner: TeamId | null
}

export interface PlayerRole {
  team: TeamId
  playerId: string
  court: CourtSide
}

export interface TimelineEntry {
  event: MatchEvent
  index: number // 在事件序列中的位置
  stateAfter: Frame
  // 仅 rally:
  stateBefore?: Frame
  server?: PlayerRole
  receiver?: PlayerRole
  swapped?: boolean // 发球方得分，本队左右互换
  flipped?: boolean // 本回合触发决胜局中途换场
  gameEnded?: TeamId | null
  matchEnded?: TeamId | null
}

export interface Timeline {
  entries: TimelineEntry[]
  /** 因局/场已结束而放不进原局的后续记录，保留待人工重放 */
  pending: MatchEvent[]
  final: Frame | null
}

import { GAME_POINT, MAX_GAMES, other } from './engine'
import type { GameSetup, MatchConfig, MatchEvent, TeamId } from './types'

export interface Drill {
  id: string
  title: string
  description: string
  config: MatchConfig
  firstGame: GameSetup
  events: MatchEvent[] // 含首局 game-start
}

let seq = 0
const eid = () => `drill-${++seq}`

const zero = { A: 0, B: 0 }

function defaultConfig(): MatchConfig {
  return {
    teamNames: { A: '甲队', B: '乙队' },
    players: {
      A: [
        { id: 'A1', name: '甲一' },
        { id: 'A2', name: '甲二' },
      ],
      B: [
        { id: 'B1', name: '乙一' },
        { id: 'B2', name: '乙二' },
      ],
    },
  }
}

function defaultCourts(): GameSetup['courts'] {
  return {
    A: { left: 'A2', right: 'A1' },
    B: { left: 'B2', right: 'B1' },
  }
}

const rally = (winner: TeamId, note = ''): MatchEvent => ({ kind: 'rally', id: eid(), winner, note })
const gameStart = (setup: GameSetup): MatchEvent => ({ kind: 'game-start', id: eid(), setup })

/** 生成一局 winner 赢、比分 GAME_POINT : loserScore 的回合序列，输家得分均匀穿插 */
function gameRallies(winner: TeamId, loserScore: number, note?: (w: TeamId, i: number) => string): MatchEvent[] {
  const loser = other(winner)
  const total = GAME_POINT + loserScore
  const loserSlots = new Set<number>()
  for (let k = 1; k <= loserScore; k++) {
    loserSlots.add(Math.floor((k * total) / (loserScore + 1)))
  }
  const out: MatchEvent[] = []
  for (let i = 0; i < total; i++) {
    const w = loserSlots.has(i) ? loser : winner
    out.push(rally(w, note?.(w, i) ?? ''))
  }
  return out
}

/** 演习一：连续丢掉发球权 —— 双方轮流得分，发球权每回合易手，站位始终不换 */
function serviceLossDrill(): Drill {
  const config = defaultConfig()
  const firstGame: GameSetup = { servingTeam: 'A', courts: defaultCourts(), initialScore: { ...zero } }
  const notes = [
    '甲队发球下网，换发',
    '乙队接发直接得分失败，换发',
    '甲队推后场出界，换发',
    '乙队抢网失误，换发',
    '甲队杀球下网，换发',
    '乙队回球不过网，换发',
    '甲队防守出界，换发',
    '乙队抽挡失误，换发',
  ]
  const events: MatchEvent[] = [gameStart(firstGame)]
  for (let i = 0; i < notes.length; i++) {
    events.push(rally(i % 2 === 0 ? 'B' : 'A', notes[i]))
  }
  return {
    id: 'service-loss',
    title: '演习一：连续丢掉发球权',
    description:
      '甲乙双方连续 8 回合轮流丢发球权。重点核对：接球方得分只换发、不换站位；发球人始终按本方分数奇偶选区。',
    config,
    firstGame,
    events,
  }
}

/** 演习二：决胜局换场 —— 打满三局，决胜局 4 分换场，局间也换场 */
function decidingGameDrill(): Drill {
  const config = defaultConfig()
  const courts = defaultCourts()
  const firstGame: GameSetup = { servingTeam: 'A', courts, initialScore: { ...zero } }

  // 第二局：上一局赢家甲队先发，乙队换了左右站位（新局站位可选）
  const g2: GameSetup = {
    servingTeam: 'A',
    courts: { A: courts.A, B: { left: 'B1', right: 'B2' } },
    initialScore: { ...zero },
  }
  // 第三局：第二局赢家乙队先发，甲队换站位
  const g3: GameSetup = {
    servingTeam: 'B',
    courts: { A: { left: 'A1', right: 'A2' }, B: { left: 'B1', right: 'B2' } },
    initialScore: { ...zero },
  }

  const events: MatchEvent[] = [
    gameStart(firstGame),
    ...gameRallies('A', 3), // 第一局 甲 7:3
    gameStart(g2),
    ...gameRallies('B', 5), // 第二局 乙 7:5
    gameStart(g3),
    // 决胜局：乙先到 4 触发换场，最终乙 7:5
    ...gameRallies('B', 5, (_w, i) => (i < 6 ? '决胜局前段' : '换场后')),
  ]
  void MAX_GAMES
  return {
    id: 'deciding-game',
    title: '演习二：决胜局换场',
    description:
      '打满三局（7:3 / 5:7 / 决胜局）。重点核对：局间换场只调场地方向；决胜局任一方先到 4 分中途换场，左右站位不动。',
    config,
    firstGame,
    events,
  }
}

export const DRILLS: Drill[] = [serviceLossDrill(), decidingGameDrill()]

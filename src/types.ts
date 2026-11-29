// ---------- 基础数据（假数据 / 赛例） ----------

/** 评委状态：present 在场；absentRound 在指定场次整轮缺席（按场次登记） */
export type JudgeStatus = 'present' | 'absentRound'

export interface Judge {
  id: string
  name: string
  status: JudgeStatus
}

/** 评分分项 */
export interface ScoreComponent {
  id: string
  name: string
  maxScore: number
}

export interface Team {
  id: string
  name: string
  side: '正方' | '反方'
  /**
   * 原始评分矩阵：scores[componentId][judgeId]
   * null = 该项漏填（评委在场但没给这一项），绝不当 0
   * 整轮缺席的评委整列都不会出现有效值
   */
  scores: Record<string, Record<string, number | null>>
}

export interface TieBreakItem {
  id: string
  name: string
  maxScore: number
}

/** 全场共用评分规则（可在页面上改） */
export interface RuleSet {
  /** 去最高去最低时，每队去掉的最高分个数 */
  dropHigh: number
  /** 去掉的最低分个数 */
  dropLow: number
  /** 单个分项有效评委分至少要几份，否则该分项待定 */
  minValidJudges: number
  /** 去掉最高最低后至少要剩几份，否则待定 */
  minRetained: number
  /** 并列时逐项试算的加赛分项及指定次序 */
  tieBreakOrder: string[]
}

/** 某场的当轮特例（覆盖共用规则，不覆盖的字段走共用规则） */
export interface RuleOverride {
  dropHigh?: number
  dropLow?: number
  minValidJudges?: number
  minRetained?: number
  /** 特例说明，页面要展示“为什么不一样” */
  reason: string
}

export interface Match {
  id: string
  name: string
  motion: string
  teamIds: string[]
  /** 该场加赛试算分（按队伍 → 加赛分项 → 分数），可在页面临时改 */
  tieSeeds: Record<string, Record<string, number | null>>
  /** 该场整轮缺席的评委 id（评委在别的场次仍可在场） */
  absentJudgeIds: string[]
  /** null = 无特例，完全走共用规则 */
  override: (Partial<Omit<RuleSet, 'tieBreakOrder'>> & { reason: string }) | null
}

export interface Scenario {
  id: string
  name: string
  description: string
  judges: Judge[]
  components: ScoreComponent[]
  tieBreakItems: TieBreakItem[]
  teams: Team[]
  matches: Match[]
  /** 该赛例初始的共用规则 */
  baseRules: RuleSet
}

// ---------- 复核状态（可持久化到 localStorage） ----------

export type ReviewStatus = 'pending' | 'recheck' | 'confirmed'

/** 一处模拟更正（未确认前只做试算，原分始终保留） */
export interface Correction {
  id: string
  matchId: string
  teamId: string
  componentId: string
  judgeId: string
  original: number | null
  corrected: number | null
  note: string
  createdAt: number
  /** confirmMatch 后置 true，更正转为正式 */
  applied: boolean
}

export interface FreezeSnapshot {
  scenarioId: string
  matchId: string
  frozenAt: number
  rules: RuleSet
  /** 冻结时已生效的更正（存档副本） */
  appliedCorrections: Correction[]
  matchResult: MatchResult
}

/** PersistedState 按赛例分别保存 */
export interface ScenarioState {
  rules: RuleSet
  corrections: Correction[]
  reviews: Record<string, ReviewStatus>
  tieSeeds: Record<string, Record<string, Record<string, number | null>>>
  freezes: Record<string, FreezeSnapshot>
}

export interface PersistedState {
  version: number
  activeScenarioId: string
  scenarios: Record<string, ScenarioState>
}

// ---------- 评分引擎输出类型 ----------

export type ExcludeReason =
  | 'judge-absent' // 评委整轮缺席
  | 'score-missing' // 在场但该项漏填
  | 'trim-high' // 按规则去掉一个最高
  | 'trim-low' // 按规则去掉一个最低

export interface ScoreEntry {
  judgeId: string
  raw: number | null
  judgeAbsent: boolean
  missing: boolean
  excluded: boolean
  reason: ExcludeReason | null
  retained: boolean
}

export type ComponentStatus = 'ok' | 'pending'

export interface ComponentResult {
  componentId: string
  entries: ScoreEntry[]
  retainedValues: number[]
  value: number | null
  status: ComponentStatus
  pendingReason: string | null
}

export type TeamStatus = 'final' | 'pending'

export interface TeamResult {
  teamId: string
  components: ComponentResult[]
  total: number | null
  status: TeamStatus
  /** 排名；待定队伍为 null */
  rank: number | null
}

export interface MatchResult {
  matchId: string
  teams: TeamResult[]
  /** 正式同分的队伍组（组内 rank 相同） */
  tieGroups: string[][]
  provisional: boolean
}

export interface TieTrialStep {
  itemId: string
  /** 每队在该加赛项上的试算值，null = 未填，无法判断 */
  values: Record<string, number | null>
  /** 本步之后仍并列的队伍 */
  tiedTeamIds: string[]
  /** null = 本步未分出先后 */
  decidedBy: string | null
  note: string
}

export interface TieTrialResult {
  groupTeamIds: string[]
  steps: TieTrialStep[]
  /** 最终次序（若全部加赛项用完仍并列，则与输入组同序，标记未决） */
  order: string[]
  decided: boolean
}

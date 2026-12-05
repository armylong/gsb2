// 配对工作台的核心数据类型。引擎是纯 TypeScript，不依赖 React，方便单测与复用。

/** 朗读位置：起读（带读/先开口）、接读（接下去读） */
export type Role = 'lead' | 'respond'

export const ROLE_LABEL: Record<Role, string> = {
  lead: '起读',
  respond: '接读',
}

/** 同学（全部使用假名） */
export interface Student {
  id: string
  name: string
  /** 短句朗读熟悉程度，1（刚起步）~ 5（很熟练） */
  level: 1 | 2 | 3 | 4 | 5
  /** 一句话特点，用于界面与排法解释 */
  tag: string
}

/** 一对里的两个位置安排 */
export interface RolePair {
  /** 起读同学 id */
  lead: string
  /** 接读同学 id */
  respond: string
}

/** 一条已确认的演练轮次记录（历史） */
export interface RoundRecord {
  id: string
  /** 卡片/页签上的名字，如「上周 · 第一轮」 */
  title: string
  /** 日期说明，如「11月24日 周一」 */
  dateLabel: string
  /** 是否为内置的两轮示例记录 */
  seeded: boolean
  /** 当时使用的起始抽签号 */
  seed: number
  /** 当时参与名单 */
  participantIds: string[]
  /** 单数时的旁听同学 */
  observerId?: string
  /** 当时的配对与位置 */
  pairs: RolePair[]
  /** 一句话结论 */
  summary: string
  /** 「当时为什么这样排」的逐条说明 */
  reasons: string[]
  /** 用户确认时间（内置记录没有） */
  createdAt?: number
}

/** 一条「必须同组」约定（某两人今天一起） */
export interface MustPair {
  id: string
  a: string
  b: string
}

/** 一组「必须错开」的人：组内任意两人都不能被配成一对 */
export interface SepGroup {
  id: string
  memberIds: string[]
}

/** 已锁定的一对（说定的组合，重排时作为固定边；可连带锁定位置） */
export interface LockedPair {
  id: string
  a: string
  b: string
  /** 锁定时这一对的位置；存在则角色也固定 */
  lead?: string
  respond?: string
}

/** 重排时希望尽量保住的上一版方案 */
export interface PreservePlan {
  pairs: RolePair[]
  observerId?: string
}

/** 一次求解的全部输入 */
export interface SolveInput {
  students: Student[]
  /** 已确认的历史轮次（避重与位置经历只认它） */
  records: RoundRecord[]
  /** 勾选参与的同学 */
  participantIds: string[]
  /** 勾选后又被「临时移掉」的同学（本次不排） */
  removedIds: string[]
  mustPairs: MustPair[]
  sepGroups: SepGroup[]
  locks: LockedPair[]
  /** 起始抽签号（只影响同分排法的稳定先后） */
  seed: number
  /** 移出某人重排时，上一版采用的方案，用于尽量保住其他组 */
  preserve?: PreservePlan | null
  /** 返回前几种排法 */
  topK?: number
}

/** 某对在历史中出现过的一次记录 */
export interface RepeatOccurrence {
  roundId: string
  roundTitle: string
  lead: string
  respond: string
}

/** 一个候选排法中某对的重复情况 */
export interface RepeatDetail {
  /** 排序后的两人 id，如 s1|s2 */
  key: string
  a: string
  b: string
  occurrences: RepeatOccurrence[]
}

/** 一个「新位置机会」 */
export interface RoleGain {
  studentId: string
  role: Role
}

/** 候选排法的量化指标（界面上逐项说清） */
export interface PlanMetrics {
  pairCount: number
  /** 重复了多少对历史组合（当前排法中与历史重合的对数） */
  repeatCount: number
  /** 让多少人次拿到了自己没练过的位置 */
  positionGain: number
  /** 起读位熟悉度之和（同分优先级） */
  levelLeadBonus: number
  /** 旁听者已练过的位置种类数（0~2，单数时用于优先让练得全的人旁听） */
  observerCover: number
  /** 保住了上一版的多少组 */
  preservedCount: number
  /** 由抽签号+方案派生的稳定散列，决定同分时的先后 */
  tieHash: number
}

/** 一个候选排法（已为每对选好最优位置） */
export interface CandidatePlan {
  /** 全方案的规范键，含位置与旁听，用于稳定去重/选中 */
  key: string
  pairs: RolePair[]
  observerId?: string
  metrics: PlanMetrics
  /** 重复历史配对明细 */
  repeatDetails: RepeatDetail[]
  /** 本轮获得新位置机会的同学 */
  roleGains: RoleGain[]
  /** 每一对的机器标注（锁定/约定/沿用/重复），供界面解释 */
  pairFlags: PairFlag[]
}

export interface PairFlag {
  key: string
  lead: string
  respond: string
  locked: boolean
  must: boolean
  preserved: boolean
  /** 该对是否带固定位置（锁定时连带锁定） */
  roleFixed: boolean
}

/** 冲突修复动作 */
export type ConflictFixAction =
  | 'remove-must'
  | 'remove-sep'
  | 'unlock'
  | 'restore-removed'
  | 'include-student'

export interface ConflictFix {
  action: ConflictFixAction
  /** 目标约定/同学 id */
  targetId: string
  label: string
}

export interface ConflictItem {
  /** 冲突类型，界面据此配色与文案 */
  kind: 'missing-member' | 'fixed-overlap' | 'must-sep' | 'infeasible'
  title: string
  detail: string
  fixes: ConflictFix[]
}

export interface SolveResult {
  feasible: boolean
  /** 枚举到的合法排法总数（每个配对组合取其最优位置） */
  totalLegal: number
  /** 评分排序后的前 topK 种 */
  plans: CandidatePlan[]
  conflicts: ConflictItem[]
}

/** 历史索引：配对边 -> 出现记录；同学 -> 各位置练过次数 */
export interface HistoryIndex {
  edgeMap: Map<string, RepeatOccurrence[]>
  roleCount: Map<string, { lead: number; respond: number }>
  roundCount: number
}

/**
 * 游泳计时复核台 —— 领域模型类型
 * 所有数据均为本地模拟，不连接任何硬件。
 */

/** 检查点（触板节点）类型：出发 / 折返 / 终点 */
export type CheckpointKind = 'start' | 'turn' | 'finish'

export interface CheckpointDef {
  /** 节点唯一 id，如 start / turn-1 / finish */
  id: string
  /** 展示名，如 出发、折返1、终点 */
  label: string
  /** 短名，如 发 / 折1 / 终 */
  short: string
  kind: CheckpointKind
  /** 节点顺序，从 0 开始 */
  order: number
  /** 该节点对应的累计游进距离（米） */
  distanceM: number
}

export type ScenarioKind = 'out-of-order' | 'missing-finish'

export interface RaceDef {
  id: string
  /** 场次名，如 演习场 A */
  name: string
  /** 场景标题 */
  scenarioTitle: string
  /** 场景说明（给计时员的复核指引） */
  scenarioBrief: string
  /** 比赛距离（米） */
  distanceM: number
  /** 池长（米） */
  poolM: number
  /** 泳道数量（泳道号 1..laneCount） */
  laneCount: number
  /** 每条泳道固定的检查点序列 */
  checkpoints: CheckpointDef[]
  /** 同一触板抖动出的两个信号，比赛时间差 <= 该阈值视为同一触板簇（秒） */
  dupWindowSec: number
  /** 相邻节点分段的合理时长区间（秒，按一个池长估算） */
  minSplitSec: number
  maxSplitSec: number
  /** 名义每池长用时（秒），作为自动对位的节奏参考 */
  paceSecPerLength: number
  scenario: ScenarioKind
  /** 该场预置的人工手记补登建议（模拟“最后一趟人工发现漏了”的记录） */
  suggestedSupplement?: {
    lane: number
    checkpointId: string
    t: number
    reason: string
    source: string
  }
}

/** 硬件原始信号：原始号与接收顺序永不变更 */
export interface RawSignal {
  /** 原始信号号（对账用，全局唯一），如 RAW-0007 */
  id: string
  /** 接收顺序号：主机收到的先后，从 1 开始，原始面板严格按它排序 */
  seq: number
  raceId: string
  /** 硬件上报的泳道（不可变；改派只改复核后的有效泳道） */
  rawLane: number
  /** 比赛时间（秒，相对发令枪 t=0，毫秒精度） */
  t: number
  /** 上报设备 */
  device: string
  /** 触板位置 */
  wall: string
  /** 模拟数据中标记的迟到包（接收顺序明显晚于其比赛时间顺位） */
  latePacket?: boolean
  /** 原始备注（主机/裁判批注） */
  note?: string
}

/** 补登信号的来源标记 */
export const SUPPLEMENT_SOURCES = ['计时员手记', '视频回放', '备用触板', '裁判记录'] as const

export type SupplementSource = (typeof SUPPLEMENT_SOURCES)[number] | string

/** 人工补登的一次信号（每次补登都带原因与来源） */
export interface Supplement {
  /** 补登记录号，如 ADD-0001 */
  id: string
  raceId: string
  lane: number
  /** 补登的比赛时间（秒） */
  t: number
  /** 补登对应检查点 id */
  checkpointId: string
  /** 补登原因 */
  reason: string
  /** 来源标记 */
  source: string
  /** 登记时间（展示用） */
  createdAt: string
  /** 操作计时员 */
  operator: string
}

export type SignalOrigin = 'raw' | 'manual'

/** 参与对位计算的统一信号视图 */
export interface SignalView {
  id: string
  raceId: string
  /** 当前有效泳道（原始信号可能经改派覆盖；补登为登记泳道） */
  lane: number
  t: number
  /** 排序键：原始信号用接收 seq；补登用较大的序号 */
  seq: number
  origin: SignalOrigin
  raw?: RawSignal
  supplement?: Supplement
}

/** 弃用标记（人工判定某信号不采用） */
export interface Exclusion {
  signalId: string
  reason: string
  at: number
}

/** 完赛确认记录；signature 与当前对位结果一致时才算有效 */
export interface Confirmation {
  signature: string
  at: string
  operator: string
}

/** 一场比赛的全部评审决策（事务 patch 直接修改它） */
export interface ReviewData {
  /** 原始信号 id -> 有效泳道覆盖（跨泳道改派）；缺省回退 rawLane */
  laneOverrides: Record<string, number>
  /** 人工采用锚定：键 `${lane}:${checkpointId}` -> 信号 id */
  pins: Record<string, string>
  /** 人工弃用的信号 */
  excluded: Record<string, Exclusion>
  /** 人工补登信号 */
  supplements: Supplement[]
  /** 各泳道完赛确认 */
  confirmed: Record<number, Confirmation>
}

/** 事务补丁：每个用户操作由一组补丁组成，撤回时应用 inverse */
export type Patch =
  | { type: 'pin'; key: string; value: string | null }
  | { type: 'exclude'; signalId: string; value: Exclusion | null }
  | { type: 'addSupplement'; supplement: Supplement }
  | { type: 'removeSupplement'; id: string }
  | { type: 'laneOverride'; signalId: string; lane: number | null }
  | { type: 'confirm'; lane: number; value: Confirmation | null }

export type TxKind = 'choose' | 'exclude' | 'add' | 'reassign' | 'confirm'

/** 一条人工操作事务（可按泳道撤回；跨泳道事务整体回滚） */
export interface TxRecord {
  id: string
  /** 单调序号 */
  at: number
  label: string
  kind: TxKind
  /** 受影响泳道集合 —— 单道撤回时据此找到“最近一次涉及本道的操作” */
  lanes: number[]
  patches: Patch[]
  inverse: Patch[]
  undone: boolean
  timeLabel: string
}

export type IssueCode =
  | 'dup-suspect'
  | 'missing'
  | 'inversion'
  | 'implausible-split'
  | 'late-packet'
  | 'cross-lane'

export interface Issue {
  code: IssueCode
  level: 'warn' | 'error' | 'info'
  message: string
}

/** 同一触板位置、时间挨得很近的一簇信号（抖动双信号） */
export interface SignalCluster {
  key: string
  /** 簇内信号，按比赛时间升序 */
  signals: SignalView[]
  /** 簇代表时间（取被采用信号的时间，默认最早） */
  t: number
  firstT: number
  lastT: number
  /** 簇内是否有 >=2 条挨得很近的信号 */
  duplicate: boolean
}

export interface ResolvedSlot {
  checkpoint: CheckpointDef
  /** 对位到该节点的簇；缺失时为 null */
  cluster: SignalCluster | null
  /** 最终采用的信号 */
  signal: SignalView | null
  adoptedId: string | null
  status: 'ok' | 'duplicate' | 'missing' | 'conflict'
  issues: Issue[]
  /** 与上一个已对位节点的分段用时（秒） */
  splitSec: number | null
}

export interface LaneResolution {
  raceId: string
  lane: number
  slots: ResolvedSlot[]
  clusters: SignalCluster[]
  /** 未被任何节点采用的信号（含被替代的抖动信号、多余信号） */
  unusedSignals: SignalView[]
  duplicateGroups: SignalCluster[]
  issues: Issue[]
  /** checkpointId -> 采用信号 id */
  mapping: Record<string, string | null>
  /** 结果签名：决策变化导致签名变化，已确认完赛自动回到待复核 */
  signature: string
  /** 所有节点都有采用信号 */
  complete: boolean
  /** 存在需要人工注意的问题 */
  hasIssues: boolean
  /** 终点采用时间（成绩） */
  finalTime: number | null
}

/** 候选选择引起的下游变化（级联预览的一行） */
export interface CascadeChange {
  checkpointId: string
  label: string
  order: number
  beforeId: string | null
  beforeT: number | null
  afterId: string | null
  afterT: number | null
  changed: boolean
  /** 变化说明 */
  detail: string
}

export interface ChoicePreview {
  /** 选定信号所属节点 */
  checkpointId: string
  signalId: string
  preview: LaneResolution
  changes: CascadeChange[]
  /** 下游是否有任一趟对位发生变化 */
  downstreamChanged: boolean
}

/** 补登校验结果 */
export interface SupplementValidation {
  ok: boolean
  errors: string[]
  warnings: string[]
  /** 目标节点相邻锚点时间，用于表单提示 */
  prevLabel?: string
  prevT?: number
  nextLabel?: string
  nextT?: number
}

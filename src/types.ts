/**
 * 舞台灯具虚拟接线表 —— 领域模型
 *
 * 号码（patch number）按分区独立编号：
 * 不同分区允许出现相同号码，例如「面光区 5 号」与「耳光区 5 号」是两个不同占用。
 */

/** 版本标识：排练版（基线快照） / 演出版（当前可编辑的安排） */
export type VersionId = 'rehearsal' | 'show'

/** 主视图标签页 */
export type ViewId = 'board' | 'compare' | 'sheet'

/** 全局提示语气 */
export type ToastTone = 'ok' | 'warn' | 'info' | 'err'

/** 分区：每个分区有自己的号码允许范围 [min, max]（含端点） */
export interface Zone {
  id: string
  /** 分区名，如「面光区」 */
  name: string
  /** 分区在接线表中的排序权重（导出按此排序） */
  order: number
  min: number
  max: number
  /** 舞台位置说明，辅助识别 */
  location?: string
}

/** 灯具规格：一种规格占用连续号码的数量 = width（通道/回路宽度） */
export interface FixtureSpec {
  id: string
  name: string
  /** 占用连续号码个数 */
  width: number
  /** 规格类别，用于对照视图着色/分类 */
  kind: 'dimmer' | 'spot' | 'wash' | 'beam' | 'moving'
}

/** 灯组：表中的一行，一个灯组可占连续若干号码 */
export interface LightGroup {
  /** 稳定身份：排练版与演出版用同一个 id 配对，改名也能找到原项 */
  id: string
  /** 灯组名称（两个版本之间允许改名） */
  name: string
  zoneId: string
  /** 起始号码（分区内编号，1 起） */
  start: number
  /** 灯具规格 id；宽度由规格决定 */
  specId: string
  /** 锁定：锁定灯组在批量试排中不可移动，且作为固定障碍 */
  locked: boolean
  /** 可选备注 */
  note?: string
}

/** 一个版本的完整清单 */
export interface PatchVersion {
  id: VersionId
  label: string
  groups: LightGroup[]
}

/** 一次单灯试算草稿（尚未提交到正式表） */
export interface GroupDraft {
  groupId: string
  zoneId: string
  start: number
  specId: string
}

/** 号码格状态 */
export type CellStatus = 'free' | 'occupied' | 'range-out' | 'collision' | 'draft-ok'

/** 越界明细（跨到本区允许范围外） */
export interface RangeViolation {
  direction: 'below' | 'above'
  /** 越界的具体号码 */
  numbers: number[]
  zoneMin: number
  zoneMax: number
  zoneName: string
}

/** 撞号明细 */
export interface CollisionInfo {
  /** 候选位置上发生撞号的号码 */
  number: number
  /** 被谁占用 */
  groupId: string
  groupName: string
  /** 占用方自身的号码区间 */
  occupantRange: [number, number]
  zoneId: string
  zoneName: string
}

/** 单个候选摆放的试算报告（越界与撞号分开收集） */
export interface PlacementReport {
  /** 候选占用的全部号码（按宽度展开） */
  cells: number[]
  width: number
  zoneId: string
  zoneName: string
  zoneMin: number
  zoneMax: number
  /** 是否为合法整数起始 */
  inputValid: boolean
  /** 越界问题（与撞号互斥维度，分开提示） */
  rangeViolations: RangeViolation[]
  /** 撞号问题（逐格列出） */
  collisions: CollisionInfo[]
  /** 越界 + 撞号 + 输入都没有问题 */
  valid: boolean
  /** 仅越界 / 仅撞号 / 两者都有 */
  problemKinds: Array<'range' | 'collision'>
}

/** 批量试排中单个灯组的提案 */
export interface BatchProposal {
  groupId: string
  /** 提案目标分区 */
  zoneId: string
  /** 提案起始号码；失败/锁定时为原起始 */
  start: number
  width: number
  /** 提案是否可排下（算法结论） */
  fit: boolean
  /** 锁定组不参与移动 */
  locked: boolean
  /** 失败原因（排不下 / 锁定） */
  reason?: string
  reasonKind?: 'locked' | 'range' | 'fragmented' | 'collision' | 'invalid-input'
  /** 用户在结果表里手动改过起始号后，实时复核出的问题 */
  manualIssues?: PlacementReport
  /** 是否勾选应用（可应用的前提是 fit 且无手动问题） */
  apply: boolean
}

/** 一次批量试排会话：纯计算产物，提交前不触碰正式数据 */
export interface BatchSession {
  /** 本次试排的选择顺序（灯组 id） */
  selectedIds: string[]
  /** 每个灯组一条提案 */
  proposals: Record<string, BatchProposal>
  /** 目标分区策略：null = 保持原分区；否则统一到该分区 */
  targetZoneId: string | null
  /** 排序策略 */
  order: 'width-desc' | 'start-asc'
  createdAt: number
}

/** 版本对照中一对灯组的变化分类 */
export type ChangeCategory =
  | 'unchanged'
  | 'renamed-only'
  | 'number-changed'
  | 'spec-changed'
  | 'renamed-and-moved'
  | 'renamed-and-spec'
  | 'moved-and-spec'
  | 'all-changed'
  | 'added'
  | 'removed'

export interface GroupDiff {
  id: string
  rehearsal?: LightGroup
  show?: LightGroup
  category: ChangeCategory
  renamed: boolean
  moved: boolean
  zoneChanged: boolean
  respeced: boolean
  /** 号码变化描述，如 11–12 → 13–16 */
  rangeBefore?: string
  rangeAfter?: string
  specBefore?: string
  specAfter?: string
}

export interface DiffReport {
  pairs: GroupDiff[]
  added: GroupDiff[]
  removed: GroupDiff[]
  counts: {
    total: number
    renamed: number
    moved: number
    respeced: number
    changed: number
    unchanged: number
  }
}

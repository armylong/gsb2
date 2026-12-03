export type Slot = 'head' | 'neck' | 'body' | 'waist' | 'legs' | 'feet' | 'hands'
export type ItemKind = 'base' | 'outer' | 'prop'

export interface ItemDef {
  id: string
  name: string
  kind: ItemKind
  slot: Slot
  /** 0 为贴身底衣，数值越大越靠外 */
  layer: number
  color: string
  cost: number
  requires?: string[]
  incompatibleWith?: string[]
  /** 显式覆盖的原始件 id（跨位置时使用） */
  covers?: string[]
  /** 短换装中不可脱下的件（发妆、缝死的结） */
  locked?: boolean
  note?: string
}

export interface SubstituteDef extends ItemDef {
  replaces: string
  invalidates?: string[]
  /** 替用品本身额外增减的动作数 */
  actionDelta: number
  reason: string
}

export interface LookRef {
  items: string[]
  /** 原始件 id -> 替用品 id */
  subs: Record<string, string>
}

export interface SegmentDef {
  id: string
  title: string
  brief: string
  tags?: string[]
  pre: LookRef
  post: LookRef
}

export interface ShowDef {
  id: string
  title: string
  brief: string
  wardrobe: ItemDef[]
  substitutes: SubstituteDef[]
  segments: SegmentDef[]
}

export interface LookItem extends ItemDef {
  viaSub?: SubstituteDef
  originalId?: string
}

export interface ResolvedLook {
  items: LookItem[]
  /** 因替用品而不再适用的配件 */
  invalidated: { item: ItemDef; by: SubstituteDef }[]
  /** 搭配件缺失（软提示，不阻止穿脱） */
  missingCompanions: { item: ItemDef; requiredBy: ItemDef }[]
  notes: string[]
  /** 有选项但引用失效的替用品 */
  badSubs: string[]
}

export interface Blocker {
  item: LookItem
  type: 'same-slot' | 'incompatible' | 'covered' | 'covered-by'
  message: string
}

export interface AddCheck {
  status: 'worn' | 'ready' | 'blocked' | 'missing-companion'
  blockers: Blocker[]
  missingCompanions: ItemDef[]
  /** 该件是否被本套里的替用品判为不再适用 */
  invalidatedBy?: SubstituteDef
  message: string
}

export interface RemoveCheck {
  status: 'removable' | 'blocked'
  blockers: Blocker[]
  message: string
}

export type Phase = 'pre' | 'post'

export type StepAction = 'remove' | 'add'

export interface PlanStep {
  action: StepAction
  item: LookItem
  cost: number
  /** 临时取下、换完复位 */
  temp?: boolean
  /** 发生顺序（从 1 起） */
  order: number
  detail: string
}

export interface PlanProblem {
  code: string
  message: string
  itemId?: string
}

export interface TransitionPlan {
  from: ResolvedLook
  to: ResolvedLook
  kept: LookItem[]
  temporary: LookItem[]
  removals: PlanStep[]
  additions: PlanStep[]
  actions: number
  baseActions: number
  actionDelta: number
  feasible: boolean
  problems: PlanProblem[]
  notes: string[]
  /** 计划签名，用于缓存比对 */
  signature?: string
  /** 排好序的完整动作序列 */
  sequence: PlanStep[]
}

export interface DiffRow {
  id: string
  label: string
  left: string
  right: string
  changed: boolean
  reasons: string[]
}

export interface LookDraft {
  items: string[]
  subs: Record<string, string>
}

export interface ShowTransition {
  key: string
  label: string
  kind: 'within' | 'between'
  fromSeg: number
  fromPhase: Phase
  toSeg: number
  toPhase: Phase
}

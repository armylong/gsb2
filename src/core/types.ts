export const SECTION_TYPES = ['guide', 'developer', 'release', 'legal'] as const
export type SectionType = (typeof SECTION_TYPES)[number]

export type Language = 'zh' | 'en'
export type RuleLanguage = Language | 'all'
export type RuleSections = SectionType[] | 'all'

export interface TermVariant {
  text: string
  /** allowed: 可接受但不首选；replace: 应替换；parenthetical: 仅括号内可作为特许简写 */
  status: 'allowed' | 'replace' | 'parenthetical'
  /** 替换建议；缺省时使用规则首选 */
  replacement?: string
  note?: string
}

export interface TermRule {
  id: string
  label: string
  language: RuleLanguage
  sectionTypes: RuleSections
  preferred: string
  variants: TermVariant[]
  priority: number
  note?: string
}

export interface Paragraph {
  id: string
  sectionId: string
  title: string
  lang: Language
  text: string
}

export interface DocSection {
  id: string
  type: SectionType
  title: string
  paragraphs: Paragraph[]
}

export interface Corpus {
  version: string
  sections: DocSection[]
}

export type HitKind = 'preferred' | 'allowed' | 'replace' | 'parenthetical' | 'nested'
export type VariantStatus = 'preferred' | 'allowed' | 'replace' | 'parenthetical'
export type VariantKind = Exclude<HitKind, 'nested'>

export interface HitTrace {
  /** 判定次序：同一段落内从 1 开始，按“长度→优先级→范围→术语表顺序”排序 */
  order: number
  candidateKey: string
  start: number
  end: number
  ruleId: string
  ruleLabel: string
  sectionScope: string
  language: RuleLanguage
  priority: number
  matchedText: string
  verdict: 'selected' | 'nested' | 'rejected'
  reason: string
}

export interface RepeatInfo {
  role: 'origin' | 'duplicate'
  count: number
  originParagraphId: string
  originParagraphTitle: string
  originStart: number
  originEnd: number
  sentence: string
}

export interface EnclosingHit {
  key: string
  text: string
  start: number
  end: number
}

export interface Hit {
  key: string
  paragraphId: string
  sectionId: string
  sectionType: SectionType
  lang: Language
  start: number
  end: number
  text: string
  ruleId: string
  ruleLabel: string
  rulePreferred: string
  variantText: string
  variantStatus: VariantStatus
  kind: HitKind
  /** 被判定为 nested 时，它原本会得到的分类 */
  nestedKind?: VariantKind
  recommended?: string
  replacementChoices: string[]
  /** 段落内展示序号 */
  ordinal: number
  contextBefore: string
  contextAfter: string
  enclosing?: EnclosingHit
  repeat?: RepeatInfo
  trace: HitTrace[]
  actionable: boolean
  note?: string
}

export interface DocumentAnalysis {
  hits: Hit[]
  byKey: Record<string, Hit>
  byParagraph: Record<string, Hit[]>
  /** 段落内所有候选的判定次序（含被判 rejected 的候选） */
  paragraphTrace: Record<string, HitTrace[]>
}

export interface Anchor {
  before: string
  after: string
  start: number
  end: number
}

export type DecisionAction = 'keep' | 'replace'
export type DecisionStatus = 'pending' | 'applied' | 'kept'

export interface Decision {
  id: string
  key: string
  paragraphId: string
  ruleId: string
  ruleLabel: string
  matchedText: string
  variantText: string
  kind: VariantKind
  action: DecisionAction
  replacement?: string
  note?: string
  status: DecisionStatus
  decidedAt: number
  appliedAt?: number
  anchor: Anchor
  start: number
  end: number
}

export interface UndoBatch {
  id: string
  at: number
  label: string
  paragraphIds: string[]
  beforeTexts: Record<string, string>
  afterTexts: Record<string, string>
  decisionsBefore: Decision[]
  decisionsAfter: Decision[]
}

export interface ReviewState {
  texts: Record<string, string>
  decisions: Decision[]
  undo: UndoBatch[]
}

export interface DiffSegment {
  type: 'same' | 'del' | 'ins'
  text: string
}

export interface PlannedEdit {
  decisionId: string
  decisionKey: string
  paragraphId: string
  start: number
  end: number
  from: string
  to: string
  ruleId: string
}

export interface ConflictCandidate {
  start: number
  end: number
  text: string
  contextBefore: string
  contextAfter: string
  hitKey?: string
  ruleLabel?: string
  note?: string
}

export interface ApplyConflict {
  decisionId: string
  decisionKey: string
  paragraphId: string
  paragraphTitle: string
  sectionTitle: string
  reason: 'anchor-changed' | 'hit-missing' | 'overlap'
  message: string
  matchedText: string
  expectedContext: string
  currentContext?: string
  candidates: ConflictCandidate[]
}

export interface ParagraphDiffPreview {
  paragraphId: string
  sectionId: string
  sectionType: SectionType
  sectionTitle: string
  paragraphTitle: string
  before: string
  after: string
  segments: DiffSegment[]
  editCount: number
}

export interface ApplyPlan {
  edits: PlannedEdit[]
  conflicts: ApplyConflict[]
  previews: ParagraphDiffPreview[]
  paragraphCount: number
  pendingKeepCount: number
}

export interface ApplyResult {
  state: ReviewState
  batch: UndoBatch
  appliedCount: number
  keptCount: number
  conflictCount: number
}

export interface SelfCheckResult {
  id: string
  title: string
  ok: boolean
  detail: string
}

export type SectionLabelMap = Record<SectionType, string>
export type KindLabelMap = Record<HitKind, string>

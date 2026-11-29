/** Shared domain types for the local material picker. */

export type CardId = string;
export type ChapterKey = string;
export type SectionKey = string;
export type OccurrenceKey = string;

export type CardKind = '示意图' | '实拍' | '图表' | '动画';

export interface MaterialCard {
  id: CardId;
  title: string;
  note: string;
  kind: CardKind;
  icon: string;
  hue: number;
  fromVersion?: number;
}

export interface SectionSpec {
  id: string;
  title: string;
  cardIds: CardId[];
}

export interface ChapterSpec {
  id: string;
  title: string;
  summary: string;
  sections: SectionSpec[];
}

export interface CourseSpec {
  id: string;
  title: string;
  shortTitle: string;
  grade: string;
  accent: string;
  chapters: ChapterSpec[];
}

export interface Textbook {
  /** 1 = 原始课本；2 = 追加过新卡/新小节的课本 */
  version: number;
  courses: CourseSpec[];
  cards: Record<CardId, MaterialCard>;
}

export interface Occurrence {
  key: OccurrenceKey;
  cardId: CardId;
  courseId: string;
  courseTitle: string;
  courseShort: string;
  chapterId: string;
  chapterTitle: string;
  sectionId: string;
  sectionTitle: string;
  chapterKey: ChapterKey;
  sectionKey: SectionKey;
  addedInVersion: number;
}

export interface RuleMark {
  at: number;
  order: number;
}

export type PickKind = 'manual' | 'search' | 'all';

export interface PickMark {
  kind: PickKind;
  at: number;
  order: number;
  query?: string;
}

export interface ExclusionMark {
  kind: 'card' | 'section';
  at: number;
  order: number;
  note?: string;
}

/** Everything that makes up one draft's teacher choices. */
export interface DraftState {
  /** chapterKey -> follow-the-whole-chapter rule */
  rules: Record<ChapterKey, RuleMark>;
  /** occurrenceKey -> explicit card pick */
  picks: Record<OccurrenceKey, PickMark>;
  /** occurrenceKey -> explicit card exclusion */
  exclusions: Record<OccurrenceKey, ExclusionMark>;
  /** sectionKey -> whole-section exclusion */
  sectionExclusions: Record<SectionKey, ExclusionMark>;
  nextOrder: number;
}

export interface ChapterRuleReason {
  type: 'chapter-rule';
  chapterKey: ChapterKey;
  rule: RuleMark;
}

export type PickReason = {
  type: 'pick';
  pick: PickMark;
};

export interface CardExcludedReason {
  type: 'card-excluded';
  exclusion: ExclusionMark;
}

export interface SectionExcludedReason {
  type: 'section-excluded';
  exclusion: ExclusionMark;
}

export interface NotSelectedReason {
  type: 'not-selected';
}

export type OccurrenceReason =
  | ChapterRuleReason
  | PickReason
  | CardExcludedReason
  | SectionExcludedReason
  | NotSelectedReason;

export interface OccurrenceStatus {
  occurrence: Occurrence;
  included: boolean;
  reason: OccurrenceReason;
}

export type TriState = 'checked' | 'indeterminate' | 'unchecked';

export interface SectionCoverage {
  sectionKey: SectionKey;
  courseId: string;
  courseTitle: string;
  chapterKey: ChapterKey;
  chapterId: string;
  title: string;
  occurrences: OccurrenceStatus[];
  total: number;
  selected: number;
  state: TriState;
  excluded: boolean;
  hasSharedCard: boolean;
}

export interface ChapterCoverage {
  chapterKey: ChapterKey;
  courseId: string;
  courseTitle: string;
  chapterId: string;
  title: string;
  summary: string;
  sections: SectionCoverage[];
  total: number;
  selected: number;
  state: TriState;
  rule: RuleMark | null;
  sharedCardCount: number;
}

export interface CourseCoverage {
  course: CourseSpec;
  chapters: ChapterCoverage[];
  total: number;
  selected: number;
}

export interface CardSourceView {
  occurrence: Occurrence;
  included: boolean;
  reason: OccurrenceReason;
}

export interface CardOutcome {
  card: MaterialCard;
  included: boolean;
  sources: CardSourceView[];
  includedSources: CardSourceView[];
  excludedSources: CardSourceView[];
  /** true when the card exists in more than one course/chapter location */
  shared: boolean;
  addedInVersion: number;
}

export interface EffectiveResult {
  courses: CourseCoverage[];
  occurrences: OccurrenceStatus[];
  occurrencesByKey: Record<OccurrenceKey, OccurrenceStatus>;
  cards: CardOutcome[];
  includedCards: CardOutcome[];
  includedCardCount: number;
  selectedOccurrenceCount: number;
  excludedOccurrenceCount: number;
}

export interface SearchResult {
  query: string;
  matchedCardIds: Set<CardId>;
  matchedOccurrenceKeys: Set<OccurrenceKey>;
  visibleChapterKeys: Set<ChapterKey>;
  visibleSectionKeys: Set<SectionKey>;
  visibleOccurrenceKeys: Set<OccurrenceKey>;
  hiddenSelectedCount: number;
  totalCardCount: number;
}

export interface DraftMeta {
  id: 'A' | 'B';
  name: string;
  state: DraftState;
}

export interface UndoRecord {
  label: string;
  state: DraftState;
  at: number;
}

export type RetentionKind = 'follow' | 'fixed';

export interface RetentionRule {
  chapterKey: string;
  courseTitle: string;
  chapterTitle: string;
  kind: RetentionKind;
  notes: string[];
  excludedSections: string[];
  clearedSections: string[];
  pickedCardTitles: string[];
}

export interface SavedBundle {
  schema: 1;
  savedAt: string;
  textbookVersion: number;
  activeDraft: 'A' | 'B';
  drafts: Record<'A' | 'B', { name: string; state: DraftState }>;
}

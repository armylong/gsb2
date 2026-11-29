import type {
  CardId,
  CardOutcome,
  CardSourceView,
  ChapterCoverage,
  CourseCoverage,
  DraftState,
  EffectiveResult,
  Occurrence,
  OccurrenceKey,
  OccurrenceStatus,
  OccurrenceReason,
  RetentionKind,
  RetentionRule,
  SearchResult,
  SectionCoverage,
  Textbook,
  TriState,
} from './types';
import type { IndexedTextbook } from './data';

/* ------------------------------------------------------------------ */
/* Draft factory                                                       */
/* ------------------------------------------------------------------ */

export function createEmptyDraft(): DraftState {
  return {
    rules: {},
    picks: {},
    exclusions: {},
    sectionExclusions: {},
    nextOrder: 1,
  };
}

export function cloneDraft(draft: DraftState): DraftState {
  return {
    rules: { ...draft.rules },
    picks: { ...draft.picks },
    exclusions: { ...draft.exclusions },
    sectionExclusions: { ...draft.sectionExclusions },
    nextOrder: draft.nextOrder,
  };
}

export function emptySectionSpec(id: string, title: string) {
  return { id, title, cardIds: [] as CardId[] };
}

/** Return a copy of the draft with the next order stamp consumed. */
function stamp(draft: DraftState): { draft: DraftState; order: number; at: number } {
  return {
    draft: { ...cloneDraft(draft), nextOrder: draft.nextOrder + 1 },
    order: draft.nextOrder,
    at: draft.nextOrder,
  };
}

/* ------------------------------------------------------------------ */
/* Occurrence resolution: last action wins                             */
/* ------------------------------------------------------------------ */

type Candidate = { order: number; reason: OccurrenceReason };

/**
 * Resolve one occurrence under a draft.
 *
 * Rule: every applicable mark (chapter rule, explicit pick, card exclusion,
 * section exclusion) competes by its action order; the latest action wins.
 * This makes "先勾整章再排除一节" naturally excluded, and an explicit re-pick
 * in another course later can bring the card back.
 */
export function resolveOccurrence(occurrence: Occurrence, draft: DraftState): OccurrenceStatus {
  const candidates: Candidate[] = [];
  const rule = draft.rules[occurrence.chapterKey];
  if (rule) {
    candidates.push({
      order: rule.order,
      reason: { type: 'chapter-rule', chapterKey: occurrence.chapterKey, rule },
    });
  }
  const pick = draft.picks[occurrence.key];
  if (pick) {
    candidates.push({ order: pick.order, reason: { type: 'pick', pick } });
  }
  const cardExclusion = draft.exclusions[occurrence.key];
  if (cardExclusion) {
    candidates.push({ order: cardExclusion.order, reason: { type: 'card-excluded', exclusion: cardExclusion } });
  }
  const sectionExclusion = draft.sectionExclusions[occurrence.sectionKey];
  if (sectionExclusion) {
    candidates.push({
      order: sectionExclusion.order,
      reason: { type: 'section-excluded', exclusion: sectionExclusion },
    });
  }
  if (candidates.length === 0) {
    return { occurrence, included: false, reason: { type: 'not-selected' } };
  }
  const latest = candidates.reduce((a, b) => (b.order > a.order ? b : a));
  const included = latest.reason.type === 'chapter-rule' || latest.reason.type === 'pick';
  return { occurrence, included, reason: latest.reason };
}

/* ------------------------------------------------------------------ */
/* Mutations                                                           */
/* ------------------------------------------------------------------ */

function occurrenceKeysInChapter(indexed: IndexedTextbook, chapterKey: string): string[] {
  return indexed.occurrences.filter((o) => o.chapterKey === chapterKey).map((o) => o.key);
}

function occurrenceKeysInSection(indexed: IndexedTextbook, sectionKey: string): string[] {
  return indexed.occurrences.filter((o) => o.sectionKey === sectionKey).map((o) => o.key);
}

/** Select the whole chapter, following any future cards added to it. */
export function selectChapter(draft: DraftState, indexed: IndexedTextbook, chapterKey: string): DraftState {
  const { draft: next, order, at } = stamp(draft);
  next.rules[chapterKey] = { at, order };
  for (const key of occurrenceKeysInChapter(indexed, chapterKey)) {
    delete next.picks[key];
    delete next.exclusions[key];
  }
  for (const occurrence of indexed.occurrences) {
    if (occurrence.chapterKey === chapterKey) delete next.sectionExclusions[occurrence.sectionKey];
  }
  return next;
}

/** Clear all choices inside a chapter (rule, picks, exclusions). */
export function clearChapter(draft: DraftState, indexed: IndexedTextbook, chapterKey: string): DraftState {
  const next = cloneDraft(draft);
  delete next.rules[chapterKey];
  for (const key of occurrenceKeysInChapter(indexed, chapterKey)) {
    delete next.picks[key];
    delete next.exclusions[key];
  }
  for (const occurrence of indexed.occurrences) {
    if (occurrence.chapterKey === chapterKey) delete next.sectionExclusions[occurrence.sectionKey];
  }
  return next;
}

/**
 * Batch selection limited to the occurrences that currently match a search.
 * Materialised as frozen picks: cards appended to the chapter later will NOT
 * be picked up, unlike a whole-chapter rule.
 */
export function selectSearchMatches(
  draft: DraftState,
  occurrenceKeys: string[],
  query: string,
  kind: 'search' | 'manual' = 'search',
): DraftState {
  const { draft: next, order, at } = stamp(draft);
  for (const key of occurrenceKeys) {
    next.picks[key] = { kind, at, order, query: kind === 'search' ? query : undefined };
    delete next.exclusions[key];
  }
  return next;
}

/** Deselect the matching occurrences only; hidden choices stay untouched. */
export function clearSearchMatches(
  draft: DraftState,
  occurrenceKeys: string[],
  indexed: IndexedTextbook,
): DraftState {
  const { draft: next, order, at } = stamp(draft);
  for (const key of occurrenceKeys) {
    const occurrence = indexed.occurrencesByKey[key];
    if (!occurrence) continue;
    delete next.picks[key];
    if (next.rules[occurrence.chapterKey]) {
      // A whole-chapter rule would re-include this card, so pin an exclusion.
      next.exclusions[key] = { kind: 'card', at, order, note: '搜索结果中取消' };
    }
  }
  return next;
}

/** Select every occurrence in a section (explicit picks, frozen list). */
export function selectSection(draft: DraftState, indexed: IndexedTextbook, sectionKey: string): DraftState {
  const { draft: next, order, at } = stamp(draft);
  delete next.sectionExclusions[sectionKey];
  for (const key of occurrenceKeysInSection(indexed, sectionKey)) {
    next.picks[key] = { kind: 'manual', at, order };
    delete next.exclusions[key];
  }
  return next;
}

/**
 * Clear every choice scoped to one section. If the chapter follows a whole
 * chapter rule, plain removal would just let the rule re-include the section,
 * so pin a card-level exclusion for each occurrence instead.
 */
export function clearSection(draft: DraftState, indexed: IndexedTextbook, sectionKey: string): DraftState {
  const occurrences = occurrenceKeysInSection(indexed, sectionKey);
  const rules = new Set(occurrences.map((key) => indexed.occurrencesByKey[key]?.chapterKey));
  const anyRule = [...rules].some((chapterKey) => chapterKey && draft.rules[chapterKey]);
  if (!anyRule) {
    const next = cloneDraft(draft);
    delete next.sectionExclusions[sectionKey];
    for (const key of occurrences) {
      delete next.picks[key];
      delete next.exclusions[key];
    }
    return next;
  }
  const { draft: next, order, at } = stamp(draft);
  delete next.sectionExclusions[sectionKey];
  for (const key of occurrences) {
    delete next.picks[key];
    next.exclusions[key] = { kind: 'card', at, order, note: '清空本节' };
  }
  return next;
}

/** Exclude the whole section, including cards appended to it later. */
export function excludeSection(
  draft: DraftState,
  indexed: IndexedTextbook,
  sectionKey: string,
  note = '整节排除',
): DraftState {
  const { draft: next, order, at } = stamp(draft);
  for (const key of occurrenceKeysInSection(indexed, sectionKey)) {
    delete next.picks[key];
    delete next.exclusions[key];
  }
  next.sectionExclusions[sectionKey] = { kind: 'section', at, order, note };
  return next;
}

/**
 * Remove a section-level exclusion. When the chapter follows a whole-chapter
 * rule, dropping the exclusion is enough and the chapter stays on "follow";
 * otherwise pin explicit picks so the section is included as-is.
 */
export function restoreSection(draft: DraftState, indexed: IndexedTextbook, sectionKey: string): DraftState {
  const occurrences = occurrenceKeysInSection(indexed, sectionKey);
  const chapterKey = indexed.occurrences.find((o) => o.sectionKey === sectionKey)?.chapterKey;
  if (chapterKey && draft.rules[chapterKey]) {
    const next = cloneDraft(draft);
    delete next.sectionExclusions[sectionKey];
    for (const key of occurrences) {
      delete next.picks[key];
      delete next.exclusions[key];
    }
    return next;
  }
  const { draft: next, order, at } = stamp(draft);
  delete next.sectionExclusions[sectionKey];
  for (const key of occurrences) {
    next.picks[key] = { kind: 'manual', at, order };
    delete next.exclusions[key];
  }
  return next;
}

/** Remove a card from the list everywhere it is referenced (one undo step). */
export function excludeCard(draft: DraftState, indexed: IndexedTextbook, cardId: CardId): DraftState {
  const { draft: next, order, at } = stamp(draft);
  for (const occurrence of indexed.occurrencesByCard[cardId] ?? []) {
    delete next.picks[occurrence.key];
    next.exclusions[occurrence.key] = { kind: 'card', at, order, note: '整张图移除' };
  }
  return next;
}

/** Flip one occurrence (a card chip in the tree, or a source in the drawer). */
export function toggleOccurrence(
  draft: DraftState,
  indexed: IndexedTextbook,
  occurrenceKey: string,
): DraftState {
  const status = resolveOccurrence(indexed.occurrencesByKey[occurrenceKey], draft);
  const { draft: next, order, at } = stamp(draft);
  if (status.included) {
    next.exclusions[occurrenceKey] = { kind: 'card', at, order, note: '单独取消' };
  } else {
    next.picks[occurrenceKey] = { kind: 'manual', at, order };
    delete next.exclusions[occurrenceKey];
  }
  return next;
}

export function clearDraft(): DraftState {
  return createEmptyDraft();
}

/* ------------------------------------------------------------------ */
/* Resolution                                                          */
/* ------------------------------------------------------------------ */

function triState(selected: number, total: number): TriState {
  if (total === 0 || selected === 0) return 'unchecked';
  if (selected === total) return 'checked';
  return 'indeterminate';
}

/**
 * Per-branch coverage counts unique cards in that branch only. A card also
 * selected through another course never turns this branch fully checked.
 */
function branchCardCoverage(statuses: OccurrenceStatus[]): { total: number; selected: number } {
  const seen = new Map<CardId, boolean>();
  for (const status of statuses) {
    seen.set(status.occurrence.cardId, (seen.get(status.occurrence.cardId) ?? false) || status.included);
  }
  let selected = 0;
  for (const included of seen.values()) if (included) selected += 1;
  return { total: seen.size, selected };
}

export function evaluateDraft(indexed: IndexedTextbook, draft: DraftState): EffectiveResult {
  const occurrences = indexed.occurrences.map((o) => resolveOccurrence(o, draft));
  const occurrencesByKey: Record<OccurrenceKey, OccurrenceStatus> = {};
  for (const status of occurrences) occurrencesByKey[status.occurrence.key] = status;

  const courses: CourseCoverage[] = indexed.textbook.courses.map((course) => {
    const chapters: ChapterCoverage[] = course.chapters.map((chapter) => {
      const chapterKey = `${course.id}/${chapter.id}`;
      const chapterStatuses = occurrences.filter((s) => s.occurrence.chapterKey === chapterKey);
      const sections: SectionCoverage[] = chapter.sections.map((section) => {
        const sectionKey = `${course.id}/${chapter.id}/${section.id}`;
        const statuses = occurrences.filter((s) => s.occurrence.sectionKey === sectionKey);
        const coverage = branchCardCoverage(statuses);
        return {
          sectionKey,
          courseId: course.id,
          courseTitle: course.title,
          chapterKey,
          chapterId: chapter.id,
          title: section.title,
          occurrences: statuses,
          total: coverage.total,
          selected: coverage.selected,
          state: triState(coverage.selected, coverage.total),
          excluded: Boolean(draft.sectionExclusions[sectionKey]),
          hasSharedCard: statuses.some((s) => indexed.occurrencesByCard[s.occurrence.cardId].length > 1),
        };
      });
      const chapterCoverage = branchCardCoverage(chapterStatuses);
      return {
        chapterKey,
        courseId: course.id,
        courseTitle: course.title,
        chapterId: chapter.id,
        title: chapter.title,
        summary: chapter.summary,
        sections,
        total: chapterCoverage.total,
        selected: chapterCoverage.selected,
        state: triState(chapterCoverage.selected, chapterCoverage.total),
        rule: draft.rules[chapterKey] ?? null,
        sharedCardCount: new Set(
          chapterStatuses
            .filter((s) => indexed.occurrencesByCard[s.occurrence.cardId].length > 1)
            .map((s) => s.occurrence.cardId),
        ).size,
      };
    });
    const courseCards = new Set<CardId>();
    let courseSelected = 0;
    for (const status of occurrences) {
      if (status.occurrence.courseId !== course.id) continue;
      courseCards.add(status.occurrence.cardId);
    }
    for (const cardId of courseCards) {
      if (occurrences.some((s) => s.occurrence.courseId === course.id && s.occurrence.cardId === cardId && s.included)) {
        courseSelected += 1;
      }
    }
    return { course, chapters, total: courseCards.size, selected: courseSelected };
  });

  const cards: CardOutcome[] = [];
  for (const cardId of Object.keys(indexed.occurrencesByCard)) {
    const card = indexed.textbook.cards[cardId];
    const statuses = indexed.occurrencesByCard[cardId].map((o) => occurrencesByKey[o.key]);
    const sources: CardSourceView[] = statuses.map((s) => ({
      occurrence: s.occurrence,
      included: s.included,
      reason: s.reason,
    }));
    const included = sources.some((s) => s.included);
    cards.push({
      card,
      included,
      sources,
      includedSources: sources.filter((s) => s.included),
      excludedSources: sources.filter((s) => !s.included),
      shared: sources.length > 1,
      addedInVersion: card.fromVersion ?? 1,
    });
  }
  // Stable order: course/chapter/section order of the first source.
  const occurrenceOrder = new Map<string, number>();
  indexed.occurrences.forEach((o, i) => occurrenceOrder.set(o.key, i));
  cards.sort((a, b) => {
    const orderOf = (c: CardOutcome) =>
      Math.min(...c.sources.map((s) => occurrenceOrder.get(s.occurrence.key) ?? 9999));
    return orderOf(a) - orderOf(b) || a.card.title.localeCompare(b.card.title, 'zh');
  });

  const includedCards = cards.filter((c) => c.included);
  return {
    courses,
    occurrences,
    occurrencesByKey,
    cards,
    includedCards,
    includedCardCount: includedCards.length,
    selectedOccurrenceCount: occurrences.filter((s) => s.included).length,
    excludedOccurrenceCount: occurrences.filter((s) => !s.included && s.reason.type !== 'not-selected').length,
  };
}

/* ------------------------------------------------------------------ */
/* Search                                                              */
/* ------------------------------------------------------------------ */

export function searchIndexed(indexed: IndexedTextbook, draft: DraftState, rawQuery: string): SearchResult {
  const query = rawQuery.trim().toLowerCase();
  const result: SearchResult = {
    query,
    matchedCardIds: new Set(),
    matchedOccurrenceKeys: new Set(),
    visibleChapterKeys: new Set(),
    visibleSectionKeys: new Set(),
    visibleOccurrenceKeys: new Set(),
    hiddenSelectedCount: 0,
    totalCardCount: indexed.occurrences.length,
  };
  if (!query) {
    for (const occurrence of indexed.occurrences) {
      result.matchedCardIds.add(occurrence.cardId);
      result.matchedOccurrenceKeys.add(occurrence.key);
      result.visibleOccurrenceKeys.add(occurrence.key);
      result.visibleChapterKeys.add(occurrence.chapterKey);
      result.visibleSectionKeys.add(occurrence.sectionKey);
    }
    result.hiddenSelectedCount = 0;
    return result;
  }
  const matchesCard = (cardId: CardId) => {
    const card = indexed.textbook.cards[cardId];
    return [card.title, card.note, card.kind].some((text) => text.toLowerCase().includes(query));
  };
  for (const occurrence of indexed.occurrences) {
    const sectionText = `${occurrence.sectionTitle} ${occurrence.chapterTitle} ${occurrence.courseTitle}`.toLowerCase();
    if (matchesCard(occurrence.cardId)) result.matchedCardIds.add(occurrence.cardId);
    if (matchesCard(occurrence.cardId) || sectionText.includes(query)) {
      result.matchedOccurrenceKeys.add(occurrence.key);
      result.visibleOccurrenceKeys.add(occurrence.key);
      result.visibleChapterKeys.add(occurrence.chapterKey);
      result.visibleSectionKeys.add(occurrence.sectionKey);
    }
  }
  for (const status of evaluateDraft(indexed, draft).occurrences) {
    if (status.included && !result.matchedOccurrenceKeys.has(status.occurrence.key)) {
      result.hiddenSelectedCount += 1;
    }
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Draft comparison                                                    */
/* ------------------------------------------------------------------ */

export interface CompareRow {
  card: CardOutcome['card'];
  inA: boolean;
  inB: boolean;
  sourcesA: CardSourceView[];
  sourcesB: CardSourceView[];
  sourceChanged: boolean;
  onlyIn: 'A' | 'B' | null;
}

export type CardInclusion = 'both' | 'only-a' | 'only-b';

export function cardInclusion(row: CompareRow): CardInclusion {
  if (row.inA && row.inB) return 'both';
  return row.inA ? 'only-a' : 'only-b';
}

export function compareDraftResults(a: EffectiveResult, b: EffectiveResult): CompareRow[] {
  const byIdB = new Map(b.cards.map((card) => [card.card.id, card]));
  const rows: CompareRow[] = [];
  for (const cardA of a.cards) {
    const cardB = byIdB.get(cardA.card.id);
    if (!cardA.included && !cardB?.included) continue;
    const sourcesA = cardA.includedSources;
    const sourcesB = cardB?.includedSources ?? [];
    const keysA = sourcesA.map((s) => s.occurrence.key).sort();
    const keysB = sourcesB.map((s) => s.occurrence.key).sort();
    const sourceChanged = keysA.length !== keysB.length || keysA.some((key, i) => key !== keysB[i]);
    rows.push({
      card: cardA.card,
      inA: cardA.included,
      inB: Boolean(cardB?.included),
      sourcesA,
      sourcesB,
      sourceChanged,
      onlyIn: cardA.included && !cardB?.included ? 'A' : cardB?.included && !cardA.included ? 'B' : null,
    });
  }
  // Cards that exist only in B's card list (defensive; textbook is shared).
  for (const cardB of b.cards) {
    if (a.cards.some((c) => c.card.id === cardB.card.id)) continue;
    if (!cardB.included) continue;
    rows.push({
      card: cardB.card,
      inA: false,
      inB: true,
      sourcesA: [],
      sourcesB: cardB.includedSources,
      sourceChanged: true,
      onlyIn: 'B',
    });
  }
  rows.sort((x, y) => {
    if (x.inA !== y.inA) return x.inA ? -1 : 1;
    if (x.inB !== y.inB) return x.inB ? -1 : 1;
    return x.card.title.localeCompare(y.card.title, 'zh');
  });
  return rows;
}

/* ------------------------------------------------------------------ */
/* "Will a future card follow?" retention rules                        */
/* ------------------------------------------------------------------ */

export const KIND_LABEL: Record<string, string> = {
  follow: '整章跟随',
  fixed: '固定清单',
};

/**
 * Summarise every chapter that has choices: whether future cards appended to
 * it will automatically be sent.
 */
export function retentionRules(indexed: IndexedTextbook, draft: DraftState): RetentionRule[] {
  const chapterKeys = new Set<string>();
  for (const key of Object.keys(draft.rules)) chapterKeys.add(key);
  for (const key of Object.keys(draft.picks)) {
    const occurrence = indexed.occurrencesByKey[key];
    if (occurrence) chapterKeys.add(occurrence.chapterKey);
  }
  for (const key of Object.keys(draft.sectionExclusions)) {
    const occurrence = indexed.occurrences.find((o) => o.sectionKey === key);
    if (occurrence) chapterKeys.add(occurrence.chapterKey);
  }
  const rules: RetentionRule[] = [];
  for (const chapterKey of chapterKeys) {
    const course = indexed.textbook.courses.find((c) => chapterKey.startsWith(`${c.id}/`));
    const chapter = course?.chapters.find((ch) => chapterKey === `${course.id}/${ch.id}`);
    if (!course || !chapter) continue;
    const rule = draft.rules[chapterKey];
    const picks = indexed.occurrences
      .filter((o) => o.chapterKey === chapterKey && draft.picks[o.key])
      .map((o) => ({ occurrence: o, pick: draft.picks[o.key] }));
    const excludedSections = chapter.sections
      .filter((s) => draft.sectionExclusions[`${course.id}/${chapter.id}/${s.id}`])
      .map((s) => s.title);
    const clearedSections = chapter.sections
      .filter((s) => {
        const sectionKey = `${course.id}/${chapter.id}/${s.id}`;
        const keys = indexed.occurrences.filter((o) => o.sectionKey === sectionKey).map((o) => o.key);
        return keys.length > 0 && keys.every((key) => draft.exclusions[key]);
      })
      .map((s) => s.title);
    const notes: string[] = [];
    if (rule) notes.push('整章勾选');
    const searchPicks = picks.filter((p) => p.pick.kind === 'search');
    const manualPicks = picks.filter((p) => p.pick.kind !== 'search');
    for (const query of new Set(searchPicks.map((p) => p.pick.query).filter(Boolean))) {
      notes.push(`搜索命中固定：${searchPicks.filter((p) => p.pick.query === query).length} 处`);
    }
    if (manualPicks.length > 0) notes.push(`手工固定：${manualPicks.length} 处`);
    const kind: RetentionKind = rule ? 'follow' : 'fixed';
    if (excludedSections.length > 0) {
      notes.push(`排除小节：${excludedSections.join('、')}`);
    }
    if (clearedSections.length > 0) {
      notes.push(`逐处取消：${clearedSections.join('、')}`);
    }
    rules.push({
      chapterKey,
      courseTitle: course.shortTitle,
      chapterTitle: chapter.title,
      kind,
      notes,
      excludedSections,
      clearedSections,
      pickedCardTitles: picks.map((p) => indexed.textbook.cards[p.occurrence.cardId].title),
    });
  }
  return rules.sort((a, b) => a.chapterKey.localeCompare(b.chapterKey));
}

export function cardRetention(card: CardOutcome, indexed: IndexedTextbook, draft: DraftState): RetentionKind {
  const follows = card.includedSources.some(
    (s) => s.reason.type === 'chapter-rule' && !excludedSectionForRule(s.occurrence, indexed, draft),
  );
  return follows ? 'follow' : 'fixed';
}

function excludedSectionForRule(occurrence: Occurrence, _indexed: IndexedTextbook, draft: DraftState): boolean {
  return Boolean(draft.sectionExclusions[occurrence.sectionKey]);
}

/* ------------------------------------------------------------------ */
/* Validation & demo helpers                                           */
/* ------------------------------------------------------------------ */

export function findStaleKeys(indexed: IndexedTextbook, draft: DraftState): string[] {
  const stale: string[] = [];
  for (const key of Object.keys(draft.picks)) if (!indexed.occurrencesByKey[key]) stale.push(key);
  for (const key of Object.keys(draft.exclusions)) if (!indexed.occurrencesByKey[key]) stale.push(key);
  for (const key of Object.keys(draft.sectionExclusions)) if (!indexed.sectionOccurrences[key]) stale.push(key);
  for (const key of Object.keys(draft.rules)) {
    const exists = indexed.textbook.courses.some(
      (c) => c.chapters.some((ch) => key === `${c.id}/${ch.id}`),
    );
    if (!exists) stale.push(key);
  }
  return stale;
}

/** Validate that every referenced card exists and ids are unique. */
export function validateTextbook(textbook: Textbook): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const course of textbook.courses) {
    if (seen.has(course.id)) problems.push(`重复课程 id：${course.id}`);
    seen.add(course.id);
    for (const chapter of course.chapters) {
      for (const section of chapter.sections) {
        for (const cardId of section.cardIds) {
          if (!textbook.cards[cardId]) problems.push(`${section.id} 引用了不存在的卡片 ${cardId}`);
        }
      }
    }
  }
  return problems;
}

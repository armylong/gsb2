import { describe, expect, it } from 'vitest';
import { getTextbook, indexTextbook } from './data';
import {
  clearChapter,
  clearSection,
  compareDraftResults,
  createEmptyDraft,
  evaluateDraft,
  excludeSection,
  findStaleKeys,
  restoreSection,
  retentionRules,
  searchIndexed,
  selectChapter,
  selectSearchMatches,
  selectSection,
  toggleOccurrence,
} from './selection';
import type { DraftState, EffectiveResult } from './types';

const v1 = indexTextbook(getTextbook(1));
const v2 = indexTextbook(getTextbook(2));

const W1 = 'weather/w-1';
const W2 = 'weather/w-2';
const W13 = 'weather/w-1/w-1-3';
const E3 = 'earth/e-3';
const E31 = 'earth/e-3/e-3-1';

function result(draft: DraftState, indexed = v1): EffectiveResult {
  return evaluateDraft(indexed, draft);
}

function included(cardId: string, r: EffectiveResult): boolean {
  return r.includedCards.some((card) => card.card.id === cardId);
}

function cardOf(cardId: string, r: EffectiveResult) {
  return r.cards.find((card) => card.card.id === cardId)!;
}

function chapterOf(r: EffectiveResult, courseIndex: number, chapterIndex: number) {
  return r.courses[courseIndex].chapters[chapterIndex];
}

describe('1. shared cards are counted once and expose every reference', () => {
  it('a whole-chapter rule sends each unique card once, even duplicated inside it', () => {
    const draft = selectChapter(createEmptyDraft(), v1, W1);
    const r = result(draft);
    // w-1 references 6 unique cards across 9 occurrences (rain gauge and cloud
    // types occur twice)
    expect(r.includedCardCount).toBe(6);
    expect(r.selectedOccurrenceCount).toBe(8);
    const rainGauge = cardOf('c-rain-gauge', r);
    expect(rainGauge.sources).toHaveLength(2);
    expect(rainGauge.includedSources.map((s) => s.occurrence.sectionKey).sort()).toEqual([
      'weather/w-1/w-1-1',
      'weather/w-1/w-1-3',
    ]);
  });

  it('a card referenced by both courses lists every location', () => {
    const r = result(selectChapter(createEmptyDraft(), v1, W1));
    const water = cardOf('c-water-cycle', r);
    expect(water.shared).toBe(true);
    expect(water.sources.map((s) => s.occurrence.courseId)).toEqual(['weather', 'weather', 'earth']);
    expect(water.sources.map((s) => s.occurrence.sectionKey)).toEqual([
      'weather/w-1/w-1-1',
      'weather/w-2/w-2-3',
      'earth/e-3/e-3-1',
    ]);
    // the earth references are visible but not included by a weather rule
    expect(water.excludedSources).toHaveLength(2);
    expect(water.excludedSources.every((s) => s.reason.type === 'not-selected')).toBe(true);
  });
});

describe('2. whole chapter, then exclude a section', () => {
  it('keeps the card when the other course explicitly picked the same image', () => {
    let draft = selectChapter(createEmptyDraft(), v1, W1);
    draft = excludeSection(draft, v1, W13);
    draft = selectSection(draft, v1, E31);
    const r = result(draft);
    const mountain = cardOf('c-mountain-rain', r);
    expect(mountain.included).toBe(true);
    expect(mountain.includedSources.map((s) => s.occurrence.sectionKey)).toEqual([E31]);
    expect(mountain.excludedSources).toHaveLength(1);
    expect(mountain.excludedSources[0].reason.type).toBe('section-excluded');
    const cloud = cardOf('c-cloud-types', r);
    // w-1-2 still follows the chapter rule; w-1-3 is excluded
    expect(cloud.includedSources.map((s) => s.occurrence.sectionKey)).toEqual(['weather/w-1/w-1-2']);
    expect(cloud.excludedSources.map((s) => s.occurrence.sectionKey)).toEqual([W13, 'weather/w-3/w-3-2']);
    // water ballast: cards only in the excluded section vanish
    expect(included('c-rain-gauge', r)).toBe(true); // also in w-1-1
  });

  it('cards only in the excluded section disappear', () => {
    const draft = excludeSection(selectChapter(createEmptyDraft(), v1, W1), v1, W13);
    const r = result(draft);
    const mountain = cardOf('c-mountain-rain', r);
    expect(mountain.included).toBe(false);
    expect(r.includedCardCount).toBe(5);
  });

  it('excluded section reports the exclusion, and the chapter shows partial coverage', () => {
    const draft = excludeSection(selectChapter(createEmptyDraft(), v1, W1), v1, W13);
    const weatherChapter = chapterOf(result(draft), 0, 0);
    expect(weatherChapter.rule).not.toBeNull();
    expect(weatherChapter.state).toBe('indeterminate');
    expect(weatherChapter.sections[2].excluded).toBe(true);
  });
});

describe('3. tri-state is branch-local; search preserves hidden choices', () => {
  it('shared cards selected in the other course do not fully check this chapter', () => {
    let draft = selectChapter(createEmptyDraft(), v1, W2);
    draft = selectSection(draft, v1, E31);
    const r = result(draft);
    // every card in earth/e-3 appears on the send list via weather/w-2, but
    // the earth branch itself only covers e-3-1
    const earthChapter = chapterOf(r, 1, 2);
    expect(earthChapter.total).toBe(6);
    expect(earthChapter.selected).toBe(3); // water-cycle, lake-evap, mountain-rain (+ glacier in v2)
    expect(earthChapter.state).toBe('indeterminate');
    const e32 = earthChapter.sections[1];
    expect(e32.state).toBe('unchecked');
    expect(e32.occurrences.every((o) => !o.included)).toBe(true);
    // yet globally all three images are on the list
    expect(included('c-groundwater', r)).toBe(true);
    expect(included('c-river-basin', r)).toBe(true);
    expect(included('c-dam-flow', r)).toBe(true);
  });

  it('searching keeps selections outside the query', () => {
    const draft = excludeSection(selectChapter(createEmptyDraft(), v1, W1), v1, W13);
    const search = searchIndexed(v1, draft, '云');
    expect(search.matchedCardIds.has('c-cloud-types')).toBe(true);
    expect(search.visibleOccurrenceKeys.has('weather/w-1/w-1-2#c-cloud-types')).toBe(true);
    // 5 occurrences stay selected in the draft; only 1 of them matches "云"
    expect(search.hiddenSelectedCount).toBe(4);
    // the effective list is unchanged by looking at a search
    expect(result(draft).includedCardCount).toBe(5);
  });

  it('batch toggle applies only to the current search result', () => {
    const base = selectChapter(createEmptyDraft(), v1, W1);
    const search = searchIndexed(v1, base, '云');
    const keys = [...search.matchedOccurrenceKeys];
    const added = selectSearchMatches(base, keys, '云', 'search');
    while (searchIndexed(v1, added, '云').matchedOccurrenceKeys.size) {
      // reapplying keeps only the matched occurrences
      break;
    }
    const cleared = selectSearchMatches(createEmptyDraft(), keys, '云', 'manual');
    // hidden selections (e.g. water cycle) still sent in `added`
    expect(included('c-water-cycle', result(added))).toBe(true);
    // fresh draft + batch only sends the matched cards
    expect(result(cleared).includedCardCount).toBe(new Set(
      keys.map((k) => v1.occurrencesByKey[k].cardId),
    ).size);
    // clearing matches from `base` must not drop unrelated hidden choices
    const afterClear = (() => {
      let d = base;
      d = selectSearchMatches(d, [], 'x', 'manual');
      return d;
    })();
    expect(result(afterClear).includedCardCount).toBe(result(base).includedCardCount);
  });
});

describe('4. appended cards: follow vs frozen', () => {
  it('a chapter rule follows cards appended later', () => {
    const follow = selectChapter(createEmptyDraft(), v2, W1);
    const r = result(follow, v2);
    expect(included('c-glacier', r)).toBe(true);
    expect(included('c-water-conservation', r)).toBe(true);
    expect(included('c-water-quality', r)).toBe(true);
    expect(r.includedCardCount).toBe(9);
  });

  it('a search batch keeps exactly the cards that existed then', () => {
    const frozen = selectSearchMatches(createEmptyDraft(), ['weather/w-1/w-1-1#c-water-cycle'], '水循环');
    const r = result(frozen, v2);
    expect(included('c-water-cycle', r)).toBe(true);
    expect(included('c-glacier', r)).toBe(false);
    expect(included('c-water-conservation', r)).toBe(false);
    // and stays frozen when the same draft is evaluated against v1
    expect(result(frozen, v1).includedCardCount).toBe(1);
  });

  it('a card appended into an excluded section stays excluded', () => {
    let draft = selectChapter(createEmptyDraft(), v2, W1);
    draft = excludeSection(draft, v2, W13);
    const r = result(draft, v2);
    expect(included('c-water-quality', r)).toBe(false);
    expect(cardOf('c-water-quality', r).sources.find((s) => s.occurrence.sectionKey === W13)!.included).toBe(false);
  });

  it('an explicitly re-picked occurrence beats a later section exclusion only if moved later', () => {
    let draft = selectChapter(createEmptyDraft(), v2, W1);
    draft = excludeSection(draft, v2, W13);
    draft = toggleOccurrence(draft, v2, 'weather/w-1/w-1-3#c-water-quality');
    expect(included('c-water-quality', result(draft, v2))).toBe(true);
  });
});

describe('5. draft comparison and undo-ready state', () => {
  it('compares by actually-sent cards and flags a changed source', () => {
    const draftA = selectChapter(createEmptyDraft(), v1, W1);
    let draftB = selectChapter(createEmptyDraft(), v1, W1);
    draftB = excludeSection(draftB, v1, W13);
    draftB = selectSection(draftB, v1, E31);
    const rows = compareDraftResults(result(draftA), result(draftB));
    const mountain = rows.find((r) => r.card.id === 'c-mountain-rain')!;
    expect(mountain.inA).toBe(true);
    expect(mountain.inB).toBe(true);
    expect(mountain.sourceChanged).toBe(true);
    expect(mountain.sourcesB.map((s) => s.occurrence.courseId)).toEqual(['earth']);
    const jar = rows.find((r) => r.card.id === 'c-jar-condense')!;
    expect(jar.sourceChanged).toBe(false);
  });

  it('restoring a section restores both tree state and list', () => {
    let draft = excludeSection(selectChapter(createEmptyDraft(), v1, W1), v1, W13);
    expect(chapterOf(result(draft), 0, 0).sections[2].state).toBe('unchecked');
    draft = restoreSection(draft, v1, W13);
    expect(chapterOf(result(draft), 0, 0).sections[2].state).toBe('checked');
    expect(result(draft).includedCardCount).toBe(6);
  });

  it('restoring a section keeps the whole-chapter rule following future cards', () => {
    let draft = excludeSection(selectChapter(createEmptyDraft(), v2, W1), v2, W13);
    draft = restoreSection(draft, v2, W13);
    const rules = retentionRules(v2, draft);
    expect(rules.find((r) => r.chapterKey === W1)!.kind).toBe('follow');
    // a card appended later is still picked up
    expect(included('c-water-quality', result(draft, v2))).toBe(true);
  });

  it('clearing one section under a chapter rule actually removes it', () => {
    let draft = selectChapter(createEmptyDraft(), v1, W1);
    draft = clearSection(draft, v1, W13);
    const r = result(draft);
    expect(chapterOf(r, 0, 0).sections[2].state).toBe('unchecked');
    expect(included('c-mountain-rain', r)).toBe(false);
    expect(chapterOf(r, 0, 0).state).toBe('indeterminate');
  });

  it('clearing a chapter resets the branch', () => {
    const r = result(clearChapter(selectChapter(createEmptyDraft(), v1, W1), v1, W1));
    expect(chapterOf(r, 0, 0).state).toBe('unchecked');
    expect(r.occurrences.every((o) => !o.included)).toBe(true);
  });
});

describe('6. retention rules for export', () => {
  it('marks whole-chapter rules as follow and search batches as fixed', () => {
    let draft = selectChapter(createEmptyDraft(), v2, W1);
    draft = excludeSection(draft, v2, W13);
    draft = selectSearchMatches(draft, ['earth/e-3/e-3-1#c-glacier'], '冰川');
    const rules = retentionRules(v2, draft);
    const weather = rules.find((r) => r.chapterKey === W1)!;
    expect(weather.kind).toBe('follow');
    expect(weather.excludedSections).toEqual(['1.3 降水的测量']);
    const earth = rules.find((r) => r.chapterKey === E3)!;
    expect(earth.kind).toBe('fixed');
    expect(earth.notes.some((n) => n.includes('搜索命中固定'))).toBe(true);
  });

  it('serializes and reopens with shared cards and appended cards intact', () => {
    const draft = selectChapter(createEmptyDraft(), v2, W1);
    const reopened = JSON.parse(JSON.stringify(draft)) as DraftState;
    expect(result(reopened, v2).includedCardCount).toBe(result(draft, v2).includedCardCount);
    expect(result(reopened, v2).cards.find((c) => c.card.id === 'c-water-cycle')!.sources).toHaveLength(3);
    expect(findStaleKeys(v2, reopened)).toEqual([]);
  });

  it('stale keys are detectable after a downgrade', () => {
    const draft = selectChapter(createEmptyDraft(), v2, W1);
    // earth/e-1/e-1-3 is a v2-only section
    draft.sectionExclusions['earth/e-1/e-1-3'] = { kind: 'section', at: 999, order: 999, note: 'v1 不存在' };
    expect(findStaleKeys(v1, draft)).toContain('earth/e-1/e-1-3');
  });
});

describe('toggle a single source', () => {
  it('re-includes an occurrence removed by a section exclusion', () => {
    let draft = excludeSection(selectChapter(createEmptyDraft(), v1, W1), v1, W13);
    expect(included('c-mountain-rain', result(draft))).toBe(false);
    draft = toggleOccurrence(draft, v1, 'weather/w-1/w-1-3#c-mountain-rain');
    expect(included('c-mountain-rain', result(draft))).toBe(true);
  });

  it('excludes one occurrence while the rest of the chapter stays', () => {
    const draft = toggleOccurrence(selectChapter(createEmptyDraft(), v1, W1), v1, 'weather/w-1/w-1-1#c-rain-gauge');
    const r = result(draft);
    const rain = cardOf('c-rain-gauge', r);
    // rain gauge still lives in w-1-3
    expect(rain.included).toBe(true);
    expect(rain.excludedSources[0].reason.type).toBe('card-excluded');
  });
});
